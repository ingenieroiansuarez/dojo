import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import { Actor } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { DatabaseService } from '../db/database.service';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { objectBody, optionalUuid } from './secrets';

export const CONSENT_SCOPES = ['minor_tenant_participation'] as const;
export type ConsentScope = (typeof CONSENT_SCOPES)[number];

export interface ConsentDocumentView {
  document_id: string;
  scope: ConsentScope;
  version: number;
  title: string;
  body: string;
  body_sha256: string;
  validity_days: number;
  is_synthetic: boolean;
}

export interface ConsentView {
  consent_id: string;
  tenant_id: string;
  subject_identity_id: string;
  scope: ConsentScope;
  document_version: number;
  /** 'expired' is derived from expires_at; the database never needs a job to mark it. */
  status: 'granted' | 'revoked' | 'expired';
  granted_at: string;
  expires_at: string;
  revoked_at: string | null;
}

interface ConsentRow {
  id: string;
  tenant_id: string;
  subject_identity_id: string;
  scope: ConsentScope;
  version: number;
  status: 'granted' | 'revoked';
  granted_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
}

const SELECT_CONSENT = `SELECT c.id, c.tenant_id, c.subject_identity_id, c.scope, d.version, c.status,
                               c.granted_at, c.expires_at, c.revoked_at
                          FROM consent c JOIN consent_document d ON d.id = c.document_id`;

const view = (r: ConsentRow): ConsentView => ({
  consent_id: r.id,
  tenant_id: r.tenant_id,
  subject_identity_id: r.subject_identity_id,
  scope: r.scope,
  document_version: r.version,
  status: r.status === 'granted' && r.expires_at.getTime() <= Date.now() ? 'expired' : r.status,
  granted_at: r.granted_at.toISOString(),
  expires_at: r.expires_at.toISOString(),
  revoked_at: r.revoked_at?.toISOString() ?? null,
});

/**
 * Versioned, revocable consents (state_machines.md). Given and withdrawn by the subject side only:
 * the adult themselves, or a minor's verified guardian, always outside a tenant context. The
 * receiving tenant can never write a consent. minor_tenant_participation gates what tenant staff
 * see of a minor (RLS identity_read) and the approval of the minor's affiliation.
 */
@Controller()
export class ConsentsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  @Get('v1/consent-documents/current')
  async current(
    @Query('scope') scope: unknown,
    @Actor() actor: { accountId: string },
  ): Promise<ConsentDocumentView> {
    if (!CONSENT_SCOPES.includes(scope as ConsentScope))
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid query',
        `scope must be one of ${CONSENT_SCOPES.join(', ')}`,
      );
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const d = await this.latest(c, scope as ConsentScope);
      if (!d) throw new ProblemException(HttpStatus.NOT_FOUND, 'No published document');
      return d;
    });
  }

  /** Grant the current version for one affiliation. Re-granting a newer version supersedes. */
  @Post('v1/consents')
  async grant(
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ConsentView> {
    const b = objectBody(body, ['affiliation_id', 'document_id']);
    const affiliationId = optionalUuid(b.affiliation_id, 'affiliation_id');
    const documentId = optionalUuid(b.document_id, 'document_id');
    if (!affiliationId || !documentId)
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        'affiliation_id and document_id required',
      );
    const result = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      // Visible only if the caller may act for the identity (affiliation_own policy).
      const af = (
        await c.query<{ tenant_id: string; identity_id: string; subject_is_minor: boolean }>(
          'SELECT tenant_id, identity_id, subject_is_minor FROM affiliation WHERE id = $1',
          [affiliationId],
        )
      ).rows[0];
      if (!af) throw new ProblemException(HttpStatus.NOT_FOUND, 'Affiliation not found');
      const doc = (
        await c.query<{ scope: ConsentScope; version: number }>(
          'SELECT scope, version FROM consent_document WHERE id = $1',
          [documentId],
        )
      ).rows[0];
      if (!doc) throw new ProblemException(HttpStatus.NOT_FOUND, 'Document not found');
      const latest = await this.latest(c, doc.scope);
      if (latest!.document_id !== documentId)
        throw new ProblemException(
          HttpStatus.CONFLICT,
          'Outdated document version',
          `current version is ${latest!.version}`,
        );
      if (doc.scope === 'minor_tenant_participation' && !af.subject_is_minor)
        throw new ProblemException(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'Scope does not apply',
          'minor_tenant_participation is given by a guardian for a minor',
        );

      // Serialize grants for the same subject and tenant (the unique index backs this up).
      await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `consent:${af.tenant_id}:${af.identity_id}:${doc.scope}`,
      ]);
      const active = (
        await c.query<ConsentRow & { document_id: string; mine: boolean; effective: boolean }>(
          `${SELECT_CONSENT.replace('SELECT c.id', 'SELECT c.document_id, c.granted_by = app.current_account() AS mine, app.has_consent(c.subject_identity_id, c.tenant_id, c.scope) AS effective, c.id')}
            WHERE c.tenant_id = $1 AND c.subject_identity_id = $2 AND c.scope = $3
              AND c.status = 'granted'`,
          [af.tenant_id, af.identity_id, doc.scope],
        )
      ).rows[0];
      // Idempotent only for the same granter, same version, and still in effect. A grant backed by
      // another guardian (who may later be removed) or by a dead link is replaced by this one.
      if (active && active.document_id === documentId && active.mine && active.effective)
        return { created: false, row: active };
      if (active) {
        // Older version, expired, another granter or a removed guardian: end it first.
        await c.query(
          `UPDATE consent SET status = 'revoked', revoked_by = app.current_account(), revoked_at = now(),
                  end_reason = 'superseded' WHERE id = $1`,
          [active.id],
        );
      }
      const id = (
        await c.query<{ id: string }>(
          `INSERT INTO consent (tenant_id, subject_identity_id, document_id, granted_by)
           VALUES ($1, $2, $3, app.current_account()) RETURNING id`,
          [af.tenant_id, af.identity_id, documentId],
        )
      ).rows[0]!.id;
      await this.audit.record(c, {
        tenantId: af.tenant_id,
        actorAccountId: actor.accountId,
        action: 'consent.granted',
        resourceType: 'consent',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { scope: doc.scope, version: doc.version, superseded: Boolean(active) },
      });
      const row = (await c.query<ConsentRow>(`${SELECT_CONSENT} WHERE c.id = $1`, [id])).rows[0]!;
      return { created: true, row };
    });
    res.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return view(result.row);
  }

  /** Withdraw at any time; tenant staff lose access to the minor's data in the same commit. */
  @Post('v1/consents/:id/revoke')
  @HttpCode(HttpStatus.OK)
  async revoke(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<ConsentView> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const { rows } = await c.query<{ tenant_id: string; scope: string }>(
        `UPDATE consent SET status = 'revoked', revoked_by = app.current_account(), revoked_at = now(),
                end_reason = 'revoked'
          WHERE id = $1 AND status = 'granted' RETURNING tenant_id, scope`,
        [id],
      );
      // Unknown, not the caller's, and already revoked consents answer the same.
      if (!rows[0]) throw new ProblemException(HttpStatus.NOT_FOUND, 'Consent not found');
      await this.audit.record(c, {
        tenantId: rows[0].tenant_id,
        actorAccountId: actor.accountId,
        action: 'consent.revoked',
        resourceType: 'consent',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { scope: rows[0].scope },
      });
      await this.outbox.enqueue(c, {
        tenantId: rows[0].tenant_id,
        type: 'consent.revoked',
        payload: { consent_id: id },
      });
      return view((await c.query<ConsentRow>(`${SELECT_CONSENT} WHERE c.id = $1`, [id])).rows[0]!);
    });
  }

  /** The caller's consents and those of the minors they are the verified guardian of. */
  @Get('v1/me/consents')
  async mine(@Actor() actor: { accountId: string }): Promise<{ items: ConsentView[] }> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const { rows } = await c.query<ConsentRow>(
        `${SELECT_CONSENT} ORDER BY c.granted_at DESC LIMIT 200`,
      );
      return { items: rows.map(view) };
    });
  }

  private async latest(c: PoolClient, scope: ConsentScope): Promise<ConsentDocumentView | null> {
    const d = (
      await c.query<{
        id: string;
        scope: ConsentScope;
        version: number;
        title: string;
        body: string;
        body_sha256: string;
        validity_days: number;
        is_synthetic: boolean;
      }>(
        `SELECT id, scope, version, title, body, body_sha256,
                extract(day FROM validity)::int AS validity_days, is_synthetic
           FROM consent_document WHERE scope = $1 ORDER BY version DESC LIMIT 1`,
        [scope],
      )
    ).rows[0];
    if (!d) return null;
    const { id, ...rest } = d;
    return { document_id: id, ...rest };
  }
}
