import { createHash } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { TenantContext } from '@mas/contracts';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { Actor, Roles } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { text } from '../curricula/curricula.controller';
import { DatabaseService } from '../db/database.service';
import { intInRange, objectBody } from '../identity/secrets';
import { guarded } from '../journal/journal.controller';
import { readBody } from '../journal/media.controller';
import { MediaRejected } from '../journal/media';
import { AuditService } from '../platform/audit.service';
import { TEACHING } from '../progress/shared';
import { oneOf, uuid } from '../sessions/sessions.controller';
import { StorageService, subjectOwner } from '../storage/storage.service';
import { checkEvidence, EVIDENCE_MAX_BYTES, EVIDENCE_TYPES, evidenceType } from './evidence';

export const CLAIM_KINDS = ['rank', 'training'] as const;
export const ATTESTATION_KINDS = ['testimony', 'verification', 'certification'] as const;
/** State machine "Revisión histórica" (04_DOMAIN_MODELS/state_machines.md), lowest first. */
export const TRUST_LEVELS = ['self_declared', 'corroborated', 'verified', 'certified'] as const;

const DISCIPLINE = /^[a-z][a-z0-9_]{1,31}$/;
const CODE = /^[a-z][a-z0-9_]{1,31}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const COUNTRY = /^[A-Z]{2}$/;
/** Same shape as the database check: an https page the subject points to, never fetched. */
const EVIDENCE_URL = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?(\/\S*)?$/;

export interface HistoryEvidence {
  evidence_id: string;
  kind: 'link' | 'document';
  label: string | null;
  url: string | null;
  content_type: string | null;
  byte_size: number | null;
  created_at: string;
}

export interface HistoryAttestation {
  kind: (typeof ATTESTATION_KINDS)[number];
  academy_name: string;
  claim_version: number;
  /** Whether it was given for the claim as it is now. Only current ones count for trust. */
  current: boolean;
  note: string | null;
  attested_at: string;
}

export interface HistoryClaim {
  claim_id: string;
  identity_id: string;
  kind: (typeof CLAIM_KINDS)[number];
  discipline_code: string;
  /** Only for rank claims. */
  rank: { scheme_code: string; level_code: string; stripes: number } | null;
  awarded_on: string | null;
  started_on: string | null;
  ended_on: string | null;
  academy_label: string | null;
  master_label: string | null;
  country_code: string | null;
  notes: string | null;
  /**
   * Computed from what the caller may see: staff count only their own academy's attestations, so
   * a claim never reveals which other academies vouched for it.
   */
  trust_level: (typeof TRUST_LEVELS)[number];
  evidence: HistoryEvidence[];
  attestations: HistoryAttestation[];
  /** Active shares (staff see only their own academy's). */
  shares: { affiliation_id: string; academy_name: string; shared_at: string }[];
  version: number;
  created_at: string;
  updated_at: string;
}

type ClaimRow = Omit<
  HistoryClaim,
  'rank' | 'created_at' | 'updated_at' | 'evidence' | 'attestations' | 'shares'
> & {
  scheme_code: string | null;
  level_code: string | null;
  stripes: number | null;
  created_at: Date;
  updated_at: Date;
  evidence: (Omit<HistoryEvidence, 'created_at'> & { created_at: string })[];
  attestations: (Omit<HistoryAttestation, 'current' | 'attested_at'> & { attested_at: string })[];
  shares: { affiliation_id: string; academy_name: string; shared_at: string }[];
};

/** Same query on both sides: RLS decides which claims, evidence, shares and attestations show. */
export async function loadClaims(
  c: PoolClient,
  where: string,
  params: unknown[],
): Promise<HistoryClaim[]> {
  const { rows } = await c.query<ClaimRow>(
    `SELECT h.id AS claim_id, h.identity_id, h.kind, h.discipline_code, h.scheme_code,
            h.level_code, h.stripes, to_char(h.awarded_on, 'YYYY-MM-DD') AS awarded_on,
            to_char(h.started_on, 'YYYY-MM-DD') AS started_on,
            to_char(h.ended_on, 'YYYY-MM-DD') AS ended_on, h.academy_label, h.master_label,
            h.country_code, h.notes, h.version, h.created_at, h.updated_at,
            CASE WHEN EXISTS (SELECT 1 FROM history_attestation a WHERE a.claim_id = h.id
                                AND a.claim_version = h.version AND a.kind = 'certification')
                   THEN 'certified'
                 WHEN EXISTS (SELECT 1 FROM history_attestation a WHERE a.claim_id = h.id
                                AND a.claim_version = h.version AND a.kind = 'verification')
                   THEN 'verified'
                 WHEN EXISTS (SELECT 1 FROM history_attestation a WHERE a.claim_id = h.id
                                AND a.claim_version = h.version)
                      OR EXISTS (SELECT 1 FROM history_evidence e WHERE e.claim_id = h.id)
                   THEN 'corroborated'
                 ELSE 'self_declared' END AS trust_level,
            coalesce((SELECT json_agg(json_build_object(
                        'evidence_id', e.id, 'kind', e.kind, 'label', e.label, 'url', e.url,
                        'content_type', e.content_type, 'byte_size', e.byte_size,
                        'created_at', e.created_at) ORDER BY e.created_at, e.id)
                        FROM history_evidence e WHERE e.claim_id = h.id), '[]') AS evidence,
            coalesce((SELECT json_agg(json_build_object(
                        'kind', a.kind, 'academy_name', coalesce((
                           SELECT ac.name FROM history_share s
                             JOIN affiliation af ON af.id = s.affiliation_id
                             JOIN academy ac ON ac.id = af.academy_id
                            WHERE s.claim_id = a.claim_id AND s.tenant_id = a.tenant_id
                            ORDER BY s.shared_at DESC LIMIT 1), ''),
                        'claim_version', a.claim_version, 'note', a.note,
                        'attested_at', a.attested_at) ORDER BY a.attested_at)
                        FROM history_attestation a WHERE a.claim_id = h.id), '[]') AS attestations,
            coalesce((SELECT json_agg(json_build_object(
                        'affiliation_id', s.affiliation_id, 'academy_name', ac.name,
                        'shared_at', s.shared_at) ORDER BY s.shared_at)
                        FROM history_share s JOIN affiliation af ON af.id = s.affiliation_id
                        JOIN academy ac ON ac.id = af.academy_id
                       WHERE s.claim_id = h.id AND s.revoked_at IS NULL), '[]') AS shares
       FROM history_claim h ${where}
      ORDER BY coalesce(h.awarded_on, h.started_on) DESC, h.created_at DESC, h.id
      LIMIT 200`,
    params,
  );
  return rows.map(({ scheme_code, level_code, stripes, ...r }) => ({
    ...r,
    rank:
      scheme_code && level_code && stripes !== null ? { scheme_code, level_code, stripes } : null,
    evidence: r.evidence.map((e) => ({ ...e, created_at: new Date(e.created_at).toISOString() })),
    attestations: r.attestations.map((a) => ({
      ...a,
      current: a.claim_version === r.version,
      attested_at: new Date(a.attested_at).toISOString(),
    })),
    shares: r.shares.map((s) => ({ ...s, shared_at: new Date(s.shared_at).toISOString() })),
    created_at: r.created_at.toISOString(),
    updated_at: r.updated_at.toISOString(),
  }));
}

function invalid(detail: string): ProblemException {
  return new ProblemException(HttpStatus.UNPROCESSABLE_ENTITY, 'Invalid body', detail);
}

function date(v: unknown, field: string, required: boolean): string | null {
  if (v === undefined || v === null) {
    if (required) throw invalid(`${field}: date`);
    return null;
  }
  if (typeof v !== 'string' || !DATE.test(v)) throw invalid(`${field}: date`);
  return v;
}

interface ClaimFields {
  discipline: string;
  scheme: string | null;
  level: string | null;
  stripes: number | null;
  awardedOn: string | null;
  startedOn: string | null;
  endedOn: string | null;
  academy: string | null;
  master: string | null;
  country: string | null;
  notes: string | null;
}

const FIELD_NAMES = [
  'discipline_code',
  'rank',
  'awarded_on',
  'started_on',
  'ended_on',
  'academy_label',
  'master_label',
  'country_code',
  'notes',
] as const;

function claimFields(b: Record<string, unknown>, kind: (typeof CLAIM_KINDS)[number]): ClaimFields {
  const discipline = b.discipline_code === undefined ? 'bjj' : b.discipline_code;
  if (typeof discipline !== 'string' || !DISCIPLINE.test(discipline))
    throw invalid('discipline_code: code');
  const country = b.country_code === undefined || b.country_code === null ? null : b.country_code;
  if (country !== null && (typeof country !== 'string' || !COUNTRY.test(country)))
    throw invalid('country_code: ISO 3166-1 alpha-2 (CO)');
  const common = {
    discipline,
    academy: text(b.academy_label, 'academy_label', 120, kind === 'training'),
    master: text(b.master_label, 'master_label', 120, false),
    country: country as string | null,
    notes: text(b.notes, 'notes', 1000, false),
  };
  if (kind === 'rank') {
    if (b.started_on !== undefined || b.ended_on !== undefined)
      throw invalid('started_on/ended_on: only for training');
    const r = objectBody(b.rank, ['scheme_code', 'level_code', 'stripes']);
    if (typeof r.scheme_code !== 'string' || !CODE.test(r.scheme_code))
      throw invalid('rank.scheme_code: code');
    if (typeof r.level_code !== 'string' || !CODE.test(r.level_code))
      throw invalid('rank.level_code: code');
    return {
      ...common,
      scheme: r.scheme_code,
      level: r.level_code,
      stripes: intInRange(r.stripes, 0, 10, 0, 'rank.stripes'),
      awardedOn: date(b.awarded_on, 'awarded_on', true),
      startedOn: null,
      endedOn: null,
    };
  }
  if (b.rank !== undefined || b.awarded_on !== undefined)
    throw invalid('rank/awarded_on: only for rank claims');
  const startedOn = date(b.started_on, 'started_on', true)!;
  const endedOn = date(b.ended_on, 'ended_on', false);
  if (endedOn !== null && endedOn < startedOn) throw invalid('ended_on: on or after started_on');
  return {
    ...common,
    scheme: null,
    level: null,
    stripes: null,
    awardedOn: null,
    startedOn,
    endedOn,
  };
}

function evidenceRejected(e: MediaRejected): ProblemException {
  if (e.reason === 'too_large')
    return new ProblemException(HttpStatus.PAYLOAD_TOO_LARGE, 'Document too large', 'at most 5 MB');
  if (e.reason === 'type') return unsupported();
  return new ProblemException(
    HttpStatus.UNPROCESSABLE_ENTITY,
    'Invalid document',
    e.reason === 'empty'
      ? 'empty body'
      : e.reason === 'malformed'
        ? 'the file is malformed or carries active content'
        : 'the file is not the type it claims to be',
  );
}

function unsupported(): ProblemException {
  return new ProblemException(
    HttpStatus.UNSUPPORTED_MEDIA_TYPE,
    'Unsupported media type',
    `Content-Type: ${EVIDENCE_TYPES.join(', ')}`,
  );
}

type EvidenceRow = {
  evidence_id: string;
  claim_id: string;
  identity_id: string;
  content_type: string;
  storage_key: string;
};

async function findDocument(
  c: PoolClient,
  claimId: string,
  evidenceId: string,
): Promise<EvidenceRow> {
  const row = (
    await c.query<EvidenceRow>(
      `SELECT id AS evidence_id, claim_id, identity_id, content_type, storage_key
         FROM history_evidence WHERE id = $1 AND claim_id = $2 AND kind = 'document'`,
      [evidenceId, claimId],
    )
  ).rows[0];
  if (!row) throw new ProblemException(HttpStatus.NOT_FOUND, 'Evidence not found');
  return row;
}

/** Stored bytes, sent so a browser never runs them. PDFs download instead of opening inline. */
async function sendDocument(storage: StorageService, res: Response, row: EvidenceRow) {
  const owner = subjectOwner(row.identity_id);
  let bytes: Buffer;
  try {
    bytes = await storage.get(storage.sign({ owner, key: row.storage_key, op: 'get' }, 60), owner);
  } catch {
    throw new ProblemException(HttpStatus.NOT_FOUND, 'Evidence not found');
  }
  const ext = row.content_type.split('/')[1] === 'jpeg' ? 'jpg' : row.content_type.split('/')[1];
  const pdf = row.content_type === 'application/pdf';
  res
    .status(200)
    .set({
      'Content-Type': row.content_type,
      'Content-Length': String(bytes.length),
      'Content-Disposition': `${pdf ? 'attachment' : 'inline'}; filename="${row.evidence_id}.${ext}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
    })
    .end(bytes);
}

/**
 * E01-02 subject side (no tenant context): the holder, or a minor's verified guardian, records
 * prior martial history, attaches evidence and shares single claims with an academy, revocably.
 * Client-generated ids make every create safe to retry.
 */
@Controller('v1/me/history-claims')
export class MyHistoryClaimsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get()
  async list(
    @Actor() actor: { accountId: string },
    @Query('identity_id') identityId?: string,
  ): Promise<{ items: HistoryClaim[] }> {
    const id = identityId === undefined ? null : uuid(identityId, 'identity_id');
    return this.db.withContext({ accountId: actor.accountId }, async (c) => ({
      items: await loadClaims(c, 'WHERE ($1::uuid IS NULL OR h.identity_id = $1)', [id]),
    }));
  }

  @Post()
  async create(
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<HistoryClaim> {
    const b = objectBody(body, ['claim_id', 'identity_id', 'kind', ...FIELD_NAMES]);
    const id = uuid(b.claim_id, 'claim_id');
    const requested = b.identity_id === undefined ? undefined : uuid(b.identity_id, 'identity_id');
    const kind = oneOf(b.kind, CLAIM_KINDS, 'kind');
    const f = claimFields(b, kind);
    const out = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const identity = (
        await c.query<{ id: string }>(
          requested
            ? 'SELECT id FROM martial_identity WHERE id = $1 AND app.may_act_for(id)'
            : 'SELECT id FROM martial_identity WHERE account_id = $1 AND app.may_act_for(id)',
          [requested ?? actor.accountId],
        )
      ).rows[0];
      if (!identity)
        throw new ProblemException(HttpStatus.FORBIDDEN, 'Cannot keep history for this identity');
      const existing = (await loadClaims(c, 'WHERE h.id = $1', [id]))[0];
      if (existing) {
        if (existing.identity_id !== identity.id || existing.kind !== kind)
          throw new ProblemException(HttpStatus.CONFLICT, 'Claim id already used');
        return { created: false, body: existing };
      }
      await guarded(c, 'history_create', () =>
        c.query(
          `INSERT INTO history_claim (id, identity_id, kind, discipline_code, scheme_code,
                                      level_code, stripes, awarded_on, started_on, ended_on,
                                      academy_label, master_label, country_code, notes,
                                      created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15)`,
          [
            id,
            identity.id,
            kind,
            f.discipline,
            f.scheme,
            f.level,
            f.stripes,
            f.awardedOn,
            f.startedOn,
            f.endedOn,
            f.academy,
            f.master,
            f.country,
            f.notes,
            actor.accountId,
          ],
        ),
      );
      await this.record(c, actor.accountId, identity.id, 'history.created', req, {
        claim_id: id,
        kind,
      });
      return { created: true, body: (await loadClaims(c, 'WHERE h.id = $1', [id]))[0]! };
    });
    res.status(out.created ? HttpStatus.CREATED : HttpStatus.OK);
    return out.body;
  }

  /** Replaces the claim's content. Attestations name the version they saw and stop counting. */
  @Put(':id')
  async update(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<HistoryClaim> {
    const b = objectBody(body, ['expected_version', ...FIELD_NAMES]);
    const expected = intInRange(b.expected_version, 1, 1_000_000, 0, 'expected_version');
    if (expected === 0) throw invalid('expected_version required');
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const cur = await this.lock(c, id, expected);
      const f = claimFields(b, cur.kind);
      await guarded(c, 'history_update', () =>
        c.query(
          `UPDATE history_claim SET discipline_code = $2, scheme_code = $3, level_code = $4,
                  stripes = $5, awarded_on = $6, started_on = $7, ended_on = $8,
                  academy_label = $9, master_label = $10, country_code = $11, notes = $12,
                  updated_by = $13, updated_at = now(), version = version + 1
            WHERE id = $1`,
          [
            id,
            f.discipline,
            f.scheme,
            f.level,
            f.stripes,
            f.awardedOn,
            f.startedOn,
            f.endedOn,
            f.academy,
            f.master,
            f.country,
            f.notes,
            actor.accountId,
          ],
        ),
      );
      await this.record(c, actor.accountId, cur.identity_id, 'history.updated', req, {
        claim_id: id,
        kind: cur.kind,
      });
      return (await loadClaims(c, 'WHERE h.id = $1', [id]))[0]!;
    });
  }

  /** The history is the person's (D02-13): deleting a claim takes its evidence and shares too. */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<void> {
    const files = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      // Same lock as uploads: an upload in flight commits first and its key is listed here.
      await c.query('SELECT 1 FROM history_claim WHERE id = $1 FOR UPDATE', [id]);
      const keys = (
        await c.query<{ storage_key: string }>(
          `SELECT storage_key FROM history_evidence WHERE claim_id = $1 AND kind = 'document'`,
          [id],
        )
      ).rows.map((r) => r.storage_key);
      const gone = (
        await c.query<{ identity_id: string; kind: string }>(
          'DELETE FROM history_claim WHERE id = $1 RETURNING identity_id, kind',
          [id],
        )
      ).rows[0];
      if (!gone) throw new ProblemException(HttpStatus.NOT_FOUND, 'Claim not found');
      await this.record(c, actor.accountId, gone.identity_id, 'history.deleted', req, {
        claim_id: id,
        kind: gone.kind,
        documents: keys.length,
      });
      return { owner: subjectOwner(gone.identity_id), keys };
    });
    for (const key of files.keys) await this.storage.remove(key, files.owner);
  }

  /** Share one claim with one of the subject's academies. Safe to retry. */
  @Post(':id/shares')
  async share(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<HistoryClaim> {
    const b = objectBody(body, ['affiliation_id']);
    const affiliationId = uuid(b.affiliation_id, 'affiliation_id');
    const out = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const claim = (await loadClaims(c, 'WHERE h.id = $1', [id]))[0];
      if (!claim) throw new ProblemException(HttpStatus.NOT_FOUND, 'Claim not found');
      if (claim.shares.some((s) => s.affiliation_id === affiliationId))
        return { created: false, body: claim };
      const af = (
        await c.query<{ tenant_id: string }>('SELECT tenant_id FROM affiliation WHERE id = $1', [
          affiliationId,
        ])
      ).rows[0];
      if (!af) throw new ProblemException(HttpStatus.NOT_FOUND, 'Affiliation not found');
      await guarded(c, 'history_share', () =>
        c.query(
          `INSERT INTO history_share (claim_id, identity_id, tenant_id, affiliation_id, shared_by)
           VALUES ($1, $2, $3, $4, $5)`,
          [id, claim.identity_id, af.tenant_id, affiliationId, actor.accountId],
        ),
      );
      await this.record(c, actor.accountId, claim.identity_id, 'history.shared', req, {
        claim_id: id,
        affiliation_id: affiliationId,
      });
      return { created: true, body: (await loadClaims(c, 'WHERE h.id = $1', [id]))[0]! };
    });
    res.status(out.created ? HttpStatus.CREATED : HttpStatus.OK);
    return out.body;
  }

  /** Revocation takes effect at once: the academy stops seeing the claim and its evidence. */
  @Delete(':id/shares/:affiliationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async unshare(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('affiliationId', new ParseUUIDPipe({ version: '4' })) affiliationId: string,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<void> {
    await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const revoked = (
        await c.query<{ identity_id: string }>(
          `UPDATE history_share SET revoked_by = $3, revoked_at = now()
            WHERE claim_id = $1 AND affiliation_id = $2 AND revoked_at IS NULL
            RETURNING identity_id`,
          [id, affiliationId, actor.accountId],
        )
      ).rows[0];
      if (!revoked) throw new ProblemException(HttpStatus.NOT_FOUND, 'Share not found');
      await this.record(c, actor.accountId, revoked.identity_id, 'history.share_revoked', req, {
        claim_id: id,
        affiliation_id: affiliationId,
      });
    });
  }

  /** A link to a page that backs the claim (a federation listing, a news item). Never fetched. */
  @Post(':id/evidence')
  async addLink(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<HistoryClaim> {
    const b = objectBody(body, ['evidence_id', 'url', 'label']);
    const evidenceId = uuid(b.evidence_id, 'evidence_id');
    const url = text(b.url, 'url', 500, true)!;
    if (!EVIDENCE_URL.test(url)) throw invalid('url: an https:// address');
    const label = text(b.label, 'label', 120, false);
    const out = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const prior = (
        await c.query<{ claim_id: string; url: string | null }>(
          'SELECT claim_id, url FROM history_evidence WHERE id = $1',
          [evidenceId],
        )
      ).rows[0];
      if (prior) {
        if (prior.claim_id !== id || prior.url !== url)
          throw new ProblemException(HttpStatus.CONFLICT, 'Evidence id already used');
        return { created: false, body: (await loadClaims(c, 'WHERE h.id = $1', [id]))[0]! };
      }
      const claim = await this.lock(c, id);
      await guarded(c, 'history_link', () =>
        c.query(
          `INSERT INTO history_evidence (id, claim_id, identity_id, kind, label, url, created_by)
           VALUES ($1, $2, $3, 'link', $4, $5, $6)`,
          [evidenceId, id, claim.identity_id, label, url, actor.accountId],
        ),
      );
      await this.record(c, actor.accountId, claim.identity_id, 'history.evidence_added', req, {
        claim_id: id,
        evidence_id: evidenceId,
        kind: 'link',
      });
      return { created: true, body: (await loadClaims(c, 'WHERE h.id = $1', [id]))[0]! };
    });
    res.status(out.created ? HttpStatus.CREATED : HttpStatus.OK);
    return out.body;
  }

  /** A photo or PDF of a certificate. The body is the raw file; ?label= names it. */
  @Put(':id/evidence/:evidenceId')
  async upload(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('evidenceId', new ParseUUIDPipe({ version: '4' })) evidenceId: string,
    @Actor() actor: { accountId: string },
    @Req() req: Request & WithRequestId,
    @Res({ passthrough: true }) res: Response,
    @Query('label') rawLabel?: string,
  ): Promise<HistoryClaim> {
    this.enabled();
    const type = evidenceType(
      (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase(),
    );
    if (!type) throw unsupported();
    const label = text(rawLabel, 'label', 120, false);
    let bytes: Buffer;
    try {
      bytes = checkEvidence(type, await readBody(req, EVIDENCE_MAX_BYTES));
    } catch (e) {
      if (e instanceof MediaRejected) throw evidenceRejected(e);
      // readBody's own 413 says "Media too large"; documents get their own wording.
      if (e instanceof ProblemException && e.getStatus() === HttpStatus.PAYLOAD_TOO_LARGE)
        throw evidenceRejected(new MediaRejected('too_large'));
      throw e;
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    let written: { key: string; owner: ReturnType<typeof subjectOwner> } | null = null;
    try {
      const out = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
        const prior = (
          await c.query<{ claim_id: string; sha256: string | null }>(
            'SELECT claim_id, sha256 FROM history_evidence WHERE id = $1',
            [evidenceId],
          )
        ).rows[0];
        if (prior) {
          if (prior.claim_id !== id || prior.sha256 !== sha256)
            throw new ProblemException(HttpStatus.CONFLICT, 'Evidence id already used');
          return { created: false, body: (await loadClaims(c, 'WHERE h.id = $1', [id]))[0]! };
        }
        const claim = await this.lock(c, id);
        const owner = subjectOwner(claim.identity_id);
        const key = this.storage.newKey(owner, 'history-evidence');
        await guarded(c, 'history_document', () =>
          c.query(
            `INSERT INTO history_evidence (id, claim_id, identity_id, kind, label, content_type,
                                           byte_size, sha256, storage_key, created_by)
             VALUES ($1, $2, $3, 'document', $4, $5, $6, $7, $8, $9)`,
            [
              evidenceId,
              id,
              claim.identity_id,
              label,
              type,
              bytes.length,
              sha256,
              key,
              actor.accountId,
            ],
          ),
        );
        await this.record(c, actor.accountId, claim.identity_id, 'history.evidence_added', req, {
          claim_id: id,
          evidence_id: evidenceId,
          kind: 'document',
          byte_size: bytes.length,
        });
        // Written last, inside the transaction: if the write fails, the row is rolled back.
        await this.storage.put(
          this.storage.sign({ owner, key, op: 'put' }, 60),
          owner,
          bytes,
          EVIDENCE_MAX_BYTES,
        );
        written = { key, owner };
        return { created: true, body: (await loadClaims(c, 'WHERE h.id = $1', [id]))[0]! };
      });
      res.status(out.created ? HttpStatus.CREATED : HttpStatus.OK);
      return out.body;
    } catch (e) {
      const w = written as { key: string; owner: ReturnType<typeof subjectOwner> } | null;
      if (w) await this.storage.remove(w.key, w.owner);
      throw e;
    }
  }

  @Get(':id/evidence/:evidenceId')
  async download(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('evidenceId', new ParseUUIDPipe({ version: '4' })) evidenceId: string,
    @Actor() actor: { accountId: string },
    @Res() res: Response,
  ): Promise<void> {
    this.enabled();
    const row = await this.db.withContext({ accountId: actor.accountId }, (c) =>
      findDocument(c, id, evidenceId),
    );
    await sendDocument(this.storage, res, row);
  }

  /**
   * Removing evidence is an edit: the claim's version moves on, so an attestation given while the
   * evidence was there stops counting.
   */
  @Delete(':id/evidence/:evidenceId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeEvidence(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('evidenceId', new ParseUUIDPipe({ version: '4' })) evidenceId: string,
    @Actor() actor: { accountId: string },
    @Req() req: WithRequestId,
  ): Promise<void> {
    const gone = await this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const claim = await this.lock(c, id);
      const row = (
        await c.query<{ kind: string; storage_key: string | null }>(
          'SELECT kind, storage_key FROM history_evidence WHERE id = $1 AND claim_id = $2',
          [evidenceId, id],
        )
      ).rows[0];
      if (!row) throw new ProblemException(HttpStatus.NOT_FOUND, 'Evidence not found');
      await c.query(
        `UPDATE history_claim SET updated_by = $2, updated_at = now(), version = version + 1
          WHERE id = $1`,
        [id, actor.accountId],
      );
      await guarded(c, 'history_evidence_delete', () =>
        c.query('DELETE FROM history_evidence WHERE id = $1', [evidenceId]),
      );
      await this.record(c, actor.accountId, claim.identity_id, 'history.evidence_removed', req, {
        claim_id: id,
        evidence_id: evidenceId,
        kind: row.kind,
      });
      return { key: row.storage_key, owner: subjectOwner(claim.identity_id) };
    });
    if (gone.key) await this.storage.remove(gone.key, gone.owner);
  }

  private enabled(): void {
    if (!this.config.historyEvidence) throw new ProblemException(HttpStatus.NOT_FOUND, 'Not found');
  }

  /** Locks a claim the caller can write and, when given, checks the expected version. */
  private async lock(
    c: PoolClient,
    id: string,
    expected?: number,
  ): Promise<{ identity_id: string; kind: (typeof CLAIM_KINDS)[number]; version: number }> {
    const cur = (
      await c.query<{ identity_id: string; kind: (typeof CLAIM_KINDS)[number]; version: number }>(
        'SELECT identity_id, kind, version FROM history_claim WHERE id = $1 FOR UPDATE',
        [id],
      )
    ).rows[0];
    if (!cur) throw new ProblemException(HttpStatus.NOT_FOUND, 'Claim not found');
    if (expected !== undefined && cur.version !== expected)
      throw new ProblemException(
        HttpStatus.CONFLICT,
        'Version conflict',
        `current version is ${cur.version}`,
      );
    return cur;
  }

  private record(
    c: PoolClient,
    accountId: string,
    identityId: string,
    action: `history.${string}`,
    req: WithRequestId,
    details: Record<string, string | number | boolean>,
  ): Promise<void> {
    return this.audit.record(c, {
      tenantId: null,
      actorAccountId: accountId,
      action,
      resourceType: 'martial_identity',
      resourceId: identityId,
      requestId: req.requestId,
      outcome: 'succeeded',
      details,
    });
  }
}

type StaffActor = { accountId: string; tenant: TenantContext };

/** Teaching staff: claims a student shared with this academy, their evidence, and attesting. */
@Controller('v1')
export class StaffHistoryClaimsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('students/:id/history-claims')
  @Roles(...TEACHING)
  async shared(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: StaffActor,
  ): Promise<{ items: HistoryClaim[] }> {
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) => {
        const found = await c.query('SELECT 1 FROM affiliation WHERE id = $1', [id]);
        if (found.rowCount === 0)
          throw new ProblemException(HttpStatus.NOT_FOUND, 'Student not found');
        return {
          items: await loadClaims(
            c,
            `WHERE h.id IN (SELECT s.claim_id FROM history_share s
                             WHERE s.affiliation_id = $1 AND s.revoked_at IS NULL)`,
            [id],
          ),
        };
      },
    );
  }

  /**
   * D02-05: testimony (any teaching role), verification (instructor or master issuer, needs
   * evidence) or certification (master issuer, a rank this academy verified). Attesting a prior
   * rank promotes nobody and never changes the rank on record.
   */
  @Post('history-claims/:id/attestations')
  @Roles(...TEACHING)
  async attest(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: StaffActor,
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<HistoryClaim> {
    const b = objectBody(body, ['kind', 'expected_version', 'note']);
    const kind = oneOf(b.kind, ATTESTATION_KINDS, 'kind');
    const expected = intInRange(b.expected_version, 1, 1_000_000, 0, 'expected_version');
    if (expected === 0) throw invalid('expected_version required');
    const note = text(b.note, 'note', 500, false);
    const tenantId = actor.tenant.tenantId;
    const allowed: Record<(typeof ATTESTATION_KINDS)[number], readonly string[]> = {
      testimony: TEACHING,
      verification: ['instructor', 'master_issuer'],
      certification: ['master_issuer'],
    };
    if (!actor.tenant.roles.some((r) => allowed[kind].includes(r)))
      throw new ProblemException(HttpStatus.FORBIDDEN, 'Role cannot give this attestation');
    const out = await this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      const claim = (await loadClaims(c, 'WHERE h.id = $1', [id]))[0];
      if (!claim) throw new ProblemException(HttpStatus.NOT_FOUND, 'Claim not found');
      if (claim.version !== expected)
        throw new ProblemException(
          HttpStatus.CONFLICT,
          'Version conflict',
          `current version is ${claim.version}`,
        );
      const done = await c.query(
        `SELECT 1 FROM history_attestation WHERE claim_id = $1 AND tenant_id = $2
            AND claim_version = $3 AND kind = $4 AND attested_by = $5`,
        [id, tenantId, expected, kind, actor.accountId],
      );
      if (done.rowCount) return { created: false, body: claim };
      await guarded(c, 'history_attest', () =>
        c.query(
          `INSERT INTO history_attestation (claim_id, tenant_id, claim_version, kind, identity_id,
                                            attested_by, note)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [id, tenantId, expected, kind, claim.identity_id, actor.accountId, note],
        ),
      );
      await this.audit.record(c, {
        tenantId,
        actorAccountId: actor.accountId,
        action: `history.${kind}`,
        resourceType: 'history_claim',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { claim_version: expected },
      });
      return { created: true, body: (await loadClaims(c, 'WHERE h.id = $1', [id]))[0]! };
    });
    res.status(out.created ? HttpStatus.CREATED : HttpStatus.OK);
    return out.body;
  }

  @Get('history-claims/:id/evidence/:evidenceId')
  @Roles(...TEACHING)
  async download(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('evidenceId', new ParseUUIDPipe({ version: '4' })) evidenceId: string,
    @Actor() actor: StaffActor,
    @Res() res: Response,
  ): Promise<void> {
    if (!this.config.historyEvidence) throw new ProblemException(HttpStatus.NOT_FOUND, 'Not found');
    const row = await this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      (c) => findDocument(c, id, evidenceId),
    );
    await sendDocument(this.storage, res, row);
  }
}
