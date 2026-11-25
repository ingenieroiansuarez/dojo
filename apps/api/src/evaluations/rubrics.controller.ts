import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { TenantContext } from '@mas/contracts';
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import { Actor, Roles } from '../auth/decorators';
import { ProblemException } from '../common/problem';
import type { WithRequestId } from '../common/request-id';
import { expectedVersion, techniqueRefs, text } from '../curricula/curricula.controller';
import { DatabaseService } from '../db/database.service';
import { intInRange, objectBody } from '../identity/secrets';
import { AuditService } from '../platform/audit.service';
import { IdempotencyService } from '../platform/idempotency.service';
import { uuid } from '../sessions/sessions.controller';

export const DIMENSIONS = ['execution', 'comprehension', 'application'] as const;
const MAX_CRITERIA = 50;

/** Staff who build rubrics and evaluate (D03-17, D03-04). */
export const EVALUATORS = ['owner', 'instructor', 'master_issuer'] as const;

export interface RubricCriterion {
  criterion_id: string;
  position: number;
  dimension: (typeof DIMENSIONS)[number];
  title: string;
  description: string | null;
  technique_refs: string[];
}

export interface Rubric {
  rubric_id: string;
  academy_id: string;
  academy_name: string;
  discipline_code: string;
  title: string;
  description: string | null;
  scale_max: number;
  status: 'draft' | 'published' | 'archived';
  based_on: string | null;
  is_synthetic: boolean;
  version: number;
  published_at: string | null;
  criterion_count: number;
}

export type RubricDetail = Rubric & { criteria: RubricCriterion[] };

interface RubricRow extends Omit<Rubric, 'published_at'> {
  published_at: Date | null;
}

const RUBRIC_SELECT = `
  SELECT r.id AS rubric_id, r.academy_id, a.name AS academy_name, r.discipline_code, r.title,
         r.description, r.scale_max, r.status, r.based_on, r.is_synthetic, r.version, r.published_at,
         (SELECT count(*)::int FROM rubric_criterion c WHERE c.rubric_id = r.id) AS criterion_count
    FROM rubric r
    JOIN academy a ON a.id = r.academy_id`;

const toRubric = (r: RubricRow): Rubric => ({
  ...r,
  published_at: r.published_at ? r.published_at.toISOString() : null,
});

/** A rubric and its criteria, as visible to the caller (tenant staff or a member, by RLS). */
export async function loadRubric(c: PoolClient, id: string): Promise<RubricDetail> {
  const row = (await c.query<RubricRow>(`${RUBRIC_SELECT} WHERE r.id = $1`, [id])).rows[0];
  if (!row) throw new ProblemException(HttpStatus.NOT_FOUND, 'Rubric not found');
  const { rows } = await c.query<RubricCriterion>(
    `SELECT id AS criterion_id, position, dimension, title, description, technique_refs
       FROM rubric_criterion WHERE rubric_id = $1 ORDER BY position`,
    [id],
  );
  return { ...toRubric(row), criteria: rows };
}

export async function listRubrics(c: PoolClient, where = ''): Promise<Rubric[]> {
  const { rows } = await c.query<RubricRow>(
    `${RUBRIC_SELECT} ${where} ORDER BY r.status = 'archived', a.name, r.title, r.created_at, r.id`,
  );
  return rows.map(toRubric);
}

/**
 * E02-02: rubrics of an academy (D03-17). Edited as drafts, frozen once published so every
 * evaluation points at the exact version it used; a new version is a copy (based_on).
 */
@Controller('v1/rubrics')
export class RubricsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Roles(...EVALUATORS)
  async list(
    @Actor() actor: { accountId: string; tenant: TenantContext },
  ): Promise<{ items: Rubric[] }> {
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) => ({ items: await listRubrics(c) }),
    );
  }

  @Get(':id')
  @Roles(...EVALUATORS)
  async detail(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: { accountId: string; tenant: TenantContext },
  ): Promise<RubricDetail> {
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      (c) => loadRubric(c, id),
    );
  }

  /** New draft, empty or copied (criteria included) from a published rubric of this tenant. */
  @Post()
  @Roles('owner', 'instructor', 'master_issuer')
  async create(
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RubricDetail> {
    const b = objectBody(body, ['academy_id', 'title', 'description', 'scale_max', 'based_on']);
    const academyId = uuid(b.academy_id, 'academy_id');
    const title = text(b.title, 'title', 120, true)!;
    const description = text(b.description, 'description', 1000, false);
    const basedOn =
      b.based_on === undefined || b.based_on === null ? null : uuid(b.based_on, 'based_on');
    const scale = intInRange(b.scale_max, 2, 10, 5, 'scale_max');
    const tenantId = actor.tenant.tenantId;
    const result = await this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
      this.idempotency.run<RubricDetail>(
        c,
        {
          actorAccountId: actor.accountId,
          tenantId,
          operation: 'createRubric',
          key,
          request: { academy_id: academyId, title, description, based_on: basedOn, scale },
        },
        async () => {
          const academy = await c.query('SELECT 1 FROM academy WHERE id = $1', [academyId]);
          if (academy.rowCount === 0)
            throw new ProblemException(HttpStatus.NOT_FOUND, 'Academy not found');
          let scaleMax = scale;
          if (basedOn) {
            const src = (
              await c.query<{ status: string; scale_max: number }>(
                'SELECT status, scale_max FROM rubric WHERE id = $1',
                [basedOn],
              )
            ).rows[0];
            if (!src) throw new ProblemException(HttpStatus.NOT_FOUND, 'Rubric not found');
            if (src.status !== 'published')
              throw new ProblemException(
                HttpStatus.CONFLICT,
                'Rubric not published',
                'only a published rubric can be copied',
              );
            // A copy keeps the scale unless the caller sets one.
            if (b.scale_max === undefined) scaleMax = src.scale_max;
          }
          const id = (
            await c.query<{ id: string }>(
              `INSERT INTO rubric (tenant_id, academy_id, title, description, scale_max, based_on, created_by)
               VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
              [tenantId, academyId, title, description, scaleMax, basedOn, actor.accountId],
            )
          ).rows[0]!.id;
          if (basedOn)
            await c.query(
              `INSERT INTO rubric_criterion (tenant_id, rubric_id, position, dimension, title,
                                             description, technique_refs)
               SELECT $1, $2, position, dimension, title, description, technique_refs
                 FROM rubric_criterion WHERE rubric_id = $3`,
              [tenantId, id, basedOn],
            );
          await this.audit.record(c, {
            tenantId,
            actorAccountId: actor.accountId,
            action: 'rubric.created',
            resourceType: 'rubric',
            resourceId: id,
            requestId: req.requestId,
            outcome: 'succeeded',
            details: { based_on: basedOn ?? 'none', scale_max: scaleMax },
          });
          return { status: 201, body: await loadRubric(c, id) };
        },
      ),
    );
    res.status(result.status);
    res.setHeader('Idempotency-Replayed', String(result.replayed));
    return result.body;
  }

  @Post(':id/criteria')
  @Roles('owner', 'instructor', 'master_issuer')
  async addCriterion(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RubricDetail> {
    const b = objectBody(body, ['dimension', 'title', 'description', 'technique_refs']);
    const dimension = b.dimension;
    if (typeof dimension !== 'string' || !(DIMENSIONS as readonly string[]).includes(dimension))
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        `dimension: ${DIMENSIONS.join('|')}`,
      );
    const title = text(b.title, 'title', 120, true)!;
    const description = text(b.description, 'description', 500, false);
    const refs = techniqueRefs(b.technique_refs, 10);
    const tenantId = actor.tenant.tenantId;
    const result = await this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
      this.idempotency.run<RubricDetail>(
        c,
        {
          actorAccountId: actor.accountId,
          tenantId,
          operation: 'addRubricCriterion',
          key,
          request: { id, dimension, title, description, technique_refs: refs },
        },
        async () => {
          await this.lockDraft(c, id);
          // Append after the last criterion; once position MAX is taken, reuse a position freed
          // by a removal so the limit counts criteria, not positions.
          const slot = (
            await c.query<{ count: number; n: number | null }>(
              `SELECT count(*)::int AS count,
                      CASE WHEN coalesce(max(position), 0) < $2 THEN coalesce(max(position), 0) + 1
                           ELSE (SELECT min(p) FROM generate_series(1, $2::int) p
                                  WHERE NOT EXISTS (SELECT 1 FROM rubric_criterion x
                                                     WHERE x.rubric_id = $1 AND x.position = p))
                      END AS n
                 FROM rubric_criterion WHERE rubric_id = $1`,
              [id, MAX_CRITERIA],
            )
          ).rows[0]!;
          const next = slot.n ?? MAX_CRITERIA + 1;
          if (slot.count >= MAX_CRITERIA || next > MAX_CRITERIA)
            throw new ProblemException(
              HttpStatus.CONFLICT,
              'Too many criteria',
              `max ${MAX_CRITERIA}`,
            );
          const criterionId = (
            await c.query<{ id: string }>(
              `INSERT INTO rubric_criterion (tenant_id, rubric_id, position, dimension, title,
                                             description, technique_refs)
               VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
              [tenantId, id, next, dimension, title, description, refs],
            )
          ).rows[0]!.id;
          await this.audit.record(c, {
            tenantId,
            actorAccountId: actor.accountId,
            action: 'rubric.criterion_added',
            resourceType: 'rubric',
            resourceId: id,
            requestId: req.requestId,
            outcome: 'succeeded',
            details: { criterion_id: criterionId, position: next, dimension },
          });
          return { status: 201, body: await loadRubric(c, id) };
        },
      ),
    );
    res.status(result.status);
    res.setHeader('Idempotency-Replayed', String(result.replayed));
    return result.body;
  }

  @Delete(':id/criteria/:criterionId')
  @HttpCode(HttpStatus.OK)
  @Roles('owner', 'instructor', 'master_issuer')
  async removeCriterion(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('criterionId', new ParseUUIDPipe({ version: '4' })) criterionId: string,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
  ): Promise<RubricDetail> {
    const tenantId = actor.tenant.tenantId;
    return this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      await this.lockDraft(c, id);
      const gone = await c.query('DELETE FROM rubric_criterion WHERE id = $1 AND rubric_id = $2', [
        criterionId,
        id,
      ]);
      if (gone.rowCount === 0)
        throw new ProblemException(HttpStatus.NOT_FOUND, 'Criterion not found');
      await this.audit.record(c, {
        tenantId,
        actorAccountId: actor.accountId,
        action: 'rubric.criterion_removed',
        resourceType: 'rubric',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { criterion_id: criterionId },
      });
      return loadRubric(c, id);
    });
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @Roles('owner', 'instructor', 'master_issuer')
  publish(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
  ): Promise<RubricDetail> {
    return this.transition(id, expectedVersion(body), 'draft', 'published', actor, req);
  }

  @Post(':id/archive')
  @HttpCode(HttpStatus.OK)
  @Roles('owner', 'instructor', 'master_issuer')
  archive(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
  ): Promise<RubricDetail> {
    return this.transition(id, expectedVersion(body), 'published', 'archived', actor, req);
  }

  private async transition(
    id: string,
    expected: number,
    from: 'draft' | 'published',
    to: 'published' | 'archived',
    actor: { accountId: string; tenant: TenantContext },
    req: WithRequestId,
  ): Promise<RubricDetail> {
    const tenantId = actor.tenant.tenantId;
    return this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      const cur = (
        await c.query<{ status: string; version: number }>(
          'SELECT status, version FROM rubric WHERE id = $1 FOR UPDATE',
          [id],
        )
      ).rows[0];
      if (!cur) throw new ProblemException(HttpStatus.NOT_FOUND, 'Rubric not found');
      if (cur.version !== expected)
        throw new ProblemException(
          HttpStatus.CONFLICT,
          'Version conflict',
          `current version is ${cur.version}`,
        );
      if (cur.status !== from)
        throw new ProblemException(
          HttpStatus.CONFLICT,
          'Invalid transition',
          `rubric is ${cur.status}`,
        );
      if (to === 'published') {
        const n = await c.query('SELECT 1 FROM rubric_criterion WHERE rubric_id = $1', [id]);
        if (n.rowCount === 0)
          throw new ProblemException(
            HttpStatus.CONFLICT,
            'Rubric is empty',
            'add at least one criterion before publishing',
          );
      }
      await c.query(
        `UPDATE rubric SET status = $2,
                published_at = CASE WHEN $2 = 'published' THEN now() ELSE published_at END
          WHERE id = $1`,
        [id, to],
      );
      await this.audit.record(c, {
        tenantId,
        actorAccountId: actor.accountId,
        action: `rubric.${to}`,
        resourceType: 'rubric',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { from, to, version: cur.version + 1 },
      });
      return loadRubric(c, id);
    });
  }

  private async lockDraft(c: PoolClient, id: string): Promise<void> {
    const cur = (
      await c.query<{ status: string }>('SELECT status FROM rubric WHERE id = $1 FOR UPDATE', [id])
    ).rows[0];
    if (!cur) throw new ProblemException(HttpStatus.NOT_FOUND, 'Rubric not found');
    if (cur.status !== 'draft')
      throw new ProblemException(
        HttpStatus.CONFLICT,
        'Rubric is not a draft',
        'copy it into a new draft to change it',
      );
  }
}
