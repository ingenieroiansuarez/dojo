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
import { DatabaseService } from '../db/database.service';
import { intInRange, objectBody } from '../identity/secrets';
import { AuditService } from '../platform/audit.service';
import { IdempotencyService } from '../platform/idempotency.service';
import { uuid } from '../sessions/sessions.controller';

/** Technique ids of @mas/knowledge-content (T001...). The DB checks the same shape. */
const TECHNIQUE_REF = /^T[0-9]{3,4}$/;
const MAX_TECHNIQUES = 30;
const MAX_UNITS = 200;

export interface CurriculumUnit {
  unit_id: string;
  position: number;
  title: string;
  objectives: string | null;
  technique_refs: string[];
}

export interface Curriculum {
  curriculum_id: string;
  scope: 'universal' | 'academy';
  academy_id: string | null;
  academy_name: string | null;
  discipline_code: string;
  title: string;
  description: string | null;
  status: 'draft' | 'published' | 'archived';
  based_on: string | null;
  is_synthetic: boolean;
  version: number;
  published_at: string | null;
  unit_count: number;
}

interface CurriculumRow extends Omit<Curriculum, 'published_at' | 'scope'> {
  published_at: Date | null;
  tenant_id: string | null;
}

const CURRICULUM_SELECT = `
  SELECT c.id AS curriculum_id, c.tenant_id, c.academy_id, a.name AS academy_name,
         c.discipline_code, c.title, c.description, c.status, c.based_on, c.is_synthetic,
         c.version, c.published_at,
         (SELECT count(*)::int FROM curriculum_unit u WHERE u.curriculum_id = c.id) AS unit_count
    FROM curriculum c
    LEFT JOIN academy a ON a.id = c.academy_id`;

const toCurriculum = ({ tenant_id, ...r }: CurriculumRow): Curriculum => ({
  ...r,
  scope: tenant_id ? 'academy' : 'universal',
  published_at: r.published_at ? r.published_at.toISOString() : null,
});

export function text(v: unknown, field: string, max: number, required: boolean): string | null {
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '' && !required)) {
    if (required)
      throw new ProblemException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Invalid body',
        `${field}: 1-${max}`,
      );
    return null;
  }
  if (typeof v !== 'string' || v.trim().length < 1 || v.trim().length > max)
    throw new ProblemException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Invalid body',
      `${field}: 1-${max}`,
    );
  return v.trim();
}

export function techniqueRefs(v: unknown, max = MAX_TECHNIQUES): string[] {
  if (v === undefined) return [];
  if (
    !Array.isArray(v) ||
    v.length > max ||
    v.some((x) => typeof x !== 'string' || !TECHNIQUE_REF.test(x))
  )
    throw new ProblemException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Invalid body',
      `technique_refs: up to ${max} technique ids (T001)`,
    );
  return [...new Set(v as string[])];
}

export function expectedVersion(body: unknown): number {
  const b = objectBody(body ?? {}, ['expected_version']);
  const v = intInRange(b.expected_version, 1, 1_000_000, 0, 'expected_version');
  if (v === 0)
    throw new ProblemException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Invalid body',
      'expected_version required',
    );
  return v;
}

/**
 * E02-01 part 2: curricula (D03-02) for class planning (D03-13). Universal curricula are global,
 * published, read-only content; an academy adopts one by copying it into its own draft. Academy
 * curricula are edited while draft and frozen once published. Every route runs in the active
 * tenant; RLS scopes rows (0009_curriculum.sql).
 */
@Controller('v1/curricula')
export class CurriculaController {
  constructor(
    private readonly db: DatabaseService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Roles('owner', 'instructor', 'reception')
  async list(
    @Actor() actor: { accountId: string; tenant: TenantContext },
  ): Promise<{ items: Curriculum[] }> {
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      async (c) => {
        const { rows } = await c.query<CurriculumRow>(
          `${CURRICULUM_SELECT}
           ORDER BY c.tenant_id NULLS FIRST, c.status = 'archived', c.title, c.created_at, c.id`,
        );
        return { items: rows.map(toCurriculum) };
      },
    );
  }

  @Get(':id')
  @Roles('owner', 'instructor', 'reception')
  async detail(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Actor() actor: { accountId: string; tenant: TenantContext },
  ): Promise<Curriculum & { units: CurriculumUnit[] }> {
    return this.db.withContext(
      { accountId: actor.accountId, tenantId: actor.tenant.tenantId },
      (c) => this.load(c, id),
    );
  }

  /** New draft, empty or copied from a published curriculum (universal or of this tenant). */
  @Post()
  @Roles('owner', 'instructor')
  async create(
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Curriculum & { units: CurriculumUnit[] }> {
    const b = objectBody(body, ['academy_id', 'title', 'description', 'based_on']);
    const academyId = uuid(b.academy_id, 'academy_id');
    const title = text(b.title, 'title', 120, true)!;
    const description = text(b.description, 'description', 1000, false);
    const basedOn =
      b.based_on === undefined || b.based_on === null ? null : uuid(b.based_on, 'based_on');
    const tenantId = actor.tenant.tenantId;
    const result = await this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
      this.idempotency.run<Curriculum & { units: CurriculumUnit[] }>(
        c,
        {
          actorAccountId: actor.accountId,
          tenantId,
          operation: 'createCurriculum',
          key,
          request: { academy_id: academyId, title, description, based_on: basedOn },
        },
        async () => {
          const academy = await c.query('SELECT 1 FROM academy WHERE id = $1', [academyId]);
          if (academy.rowCount === 0)
            throw new ProblemException(HttpStatus.NOT_FOUND, 'Academy not found');
          let discipline = 'bjj';
          if (basedOn) {
            const src = (
              await c.query<{ status: string; discipline_code: string }>(
                'SELECT status, discipline_code FROM curriculum WHERE id = $1',
                [basedOn],
              )
            ).rows[0];
            if (!src) throw new ProblemException(HttpStatus.NOT_FOUND, 'Curriculum not found');
            if (src.status !== 'published')
              throw new ProblemException(
                HttpStatus.CONFLICT,
                'Curriculum not published',
                'only a published curriculum can be copied',
              );
            discipline = src.discipline_code;
          }
          const id = (
            await c.query<{ id: string }>(
              `INSERT INTO curriculum (tenant_id, academy_id, discipline_code, title, description,
                                       based_on, created_by)
               VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
              [tenantId, academyId, discipline, title, description, basedOn, actor.accountId],
            )
          ).rows[0]!.id;
          if (basedOn)
            await c.query(
              `INSERT INTO curriculum_unit (curriculum_id, position, title, objectives, technique_refs)
               SELECT $1, position, title, objectives, technique_refs
                 FROM curriculum_unit WHERE curriculum_id = $2`,
              [id, basedOn],
            );
          await this.audit.record(c, {
            tenantId,
            actorAccountId: actor.accountId,
            action: 'curriculum.created',
            resourceType: 'curriculum',
            resourceId: id,
            requestId: req.requestId,
            outcome: 'succeeded',
            details: { based_on: basedOn ?? 'none' },
          });
          return { status: 201, body: await this.load(c, id) };
        },
      ),
    );
    res.status(result.status);
    res.setHeader('Idempotency-Replayed', String(result.replayed));
    return result.body;
  }

  /** Appends a unit to a draft of this tenant. */
  @Post(':id/units')
  @Roles('owner', 'instructor')
  async addUnit(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Curriculum & { units: CurriculumUnit[] }> {
    const b = objectBody(body, ['title', 'objectives', 'technique_refs']);
    const title = text(b.title, 'title', 120, true)!;
    const objectives = text(b.objectives, 'objectives', 1000, false);
    const refs = techniqueRefs(b.technique_refs);
    const tenantId = actor.tenant.tenantId;
    const result = await this.db.withContext({ accountId: actor.accountId, tenantId }, (c) =>
      this.idempotency.run<Curriculum & { units: CurriculumUnit[] }>(
        c,
        {
          actorAccountId: actor.accountId,
          tenantId,
          operation: 'addCurriculumUnit',
          key,
          request: { id, title, objectives, technique_refs: refs },
        },
        async () => {
          await this.lockDraft(c, id, tenantId);
          const next = (
            await c.query<{ n: number; count: number }>(
              `SELECT coalesce(max(position), 0) + 1 AS n, count(*)::int AS count
                 FROM curriculum_unit WHERE curriculum_id = $1`,
              [id],
            )
          ).rows[0]!;
          if (next.count >= MAX_UNITS || next.n > MAX_UNITS)
            throw new ProblemException(HttpStatus.CONFLICT, 'Too many units', `max ${MAX_UNITS}`);
          const unitId = (
            await c.query<{ id: string }>(
              `INSERT INTO curriculum_unit (curriculum_id, position, title, objectives, technique_refs)
               VALUES ($1, $2, $3, $4, $5) RETURNING id`,
              [id, next.n, title, objectives, refs],
            )
          ).rows[0]!.id;
          await this.audit.record(c, {
            tenantId,
            actorAccountId: actor.accountId,
            action: 'curriculum.unit_added',
            resourceType: 'curriculum',
            resourceId: id,
            requestId: req.requestId,
            outcome: 'succeeded',
            details: { unit_id: unitId, position: next.n, techniques: refs.length },
          });
          return { status: 201, body: await this.load(c, id) };
        },
      ),
    );
    res.status(result.status);
    res.setHeader('Idempotency-Replayed', String(result.replayed));
    return result.body;
  }

  @Delete(':id/units/:unitId')
  @HttpCode(HttpStatus.OK)
  @Roles('owner', 'instructor')
  async removeUnit(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('unitId', new ParseUUIDPipe({ version: '4' })) unitId: string,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
  ): Promise<Curriculum & { units: CurriculumUnit[] }> {
    const tenantId = actor.tenant.tenantId;
    return this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      await this.lockDraft(c, id, tenantId);
      const gone = await c.query(
        'DELETE FROM curriculum_unit WHERE id = $1 AND curriculum_id = $2',
        [unitId, id],
      );
      if (gone.rowCount === 0) throw new ProblemException(HttpStatus.NOT_FOUND, 'Unit not found');
      await this.audit.record(c, {
        tenantId,
        actorAccountId: actor.accountId,
        action: 'curriculum.unit_removed',
        resourceType: 'curriculum',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { unit_id: unitId },
      });
      return this.load(c, id);
    });
  }

  /** draft -> published: freezes the content so classes can be planned on it. */
  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @Roles('owner', 'instructor')
  publish(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
  ): Promise<Curriculum & { units: CurriculumUnit[] }> {
    return this.transition(id, expectedVersion(body), 'draft', 'published', actor, req);
  }

  /** published -> archived: no new plans on it; classes already planned keep their unit. */
  @Post(':id/archive')
  @HttpCode(HttpStatus.OK)
  @Roles('owner', 'instructor')
  archive(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: unknown,
    @Actor() actor: { accountId: string; tenant: TenantContext },
    @Req() req: WithRequestId,
  ): Promise<Curriculum & { units: CurriculumUnit[] }> {
    return this.transition(id, expectedVersion(body), 'published', 'archived', actor, req);
  }

  private async transition(
    id: string,
    expected: number,
    from: 'draft' | 'published',
    to: 'published' | 'archived',
    actor: { accountId: string; tenant: TenantContext },
    req: WithRequestId,
  ): Promise<Curriculum & { units: CurriculumUnit[] }> {
    const tenantId = actor.tenant.tenantId;
    return this.db.withContext({ accountId: actor.accountId, tenantId }, async (c) => {
      const cur = (
        await c.query<{ status: string; version: number }>(
          'SELECT status, version FROM curriculum WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
          [id, tenantId],
        )
      ).rows[0];
      if (!cur) throw new ProblemException(HttpStatus.NOT_FOUND, 'Curriculum not found');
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
          `curriculum is ${cur.status}`,
        );
      if (to === 'published') {
        const units = await c.query('SELECT 1 FROM curriculum_unit WHERE curriculum_id = $1', [id]);
        if (units.rowCount === 0)
          throw new ProblemException(
            HttpStatus.CONFLICT,
            'Curriculum is empty',
            'add at least one unit before publishing',
          );
      }
      await c.query(
        `UPDATE curriculum SET status = $2,
                published_at = CASE WHEN $2 = 'published' THEN now() ELSE published_at END
          WHERE id = $1`,
        [id, to],
      );
      await this.audit.record(c, {
        tenantId,
        actorAccountId: actor.accountId,
        action: `curriculum.${to}`,
        resourceType: 'curriculum',
        resourceId: id,
        requestId: req.requestId,
        outcome: 'succeeded',
        details: { from, to, version: cur.version + 1 },
      });
      return this.load(c, id);
    });
  }

  /** Locks a draft of this tenant before its units change (serializes positions). */
  private async lockDraft(c: PoolClient, id: string, tenantId: string): Promise<void> {
    const cur = (
      await c.query<{ status: string }>(
        'SELECT status FROM curriculum WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
        [id, tenantId],
      )
    ).rows[0];
    if (!cur) throw new ProblemException(HttpStatus.NOT_FOUND, 'Curriculum not found');
    if (cur.status !== 'draft')
      throw new ProblemException(
        HttpStatus.CONFLICT,
        'Curriculum is not a draft',
        'copy it into a new draft to change it',
      );
  }

  private async load(c: PoolClient, id: string): Promise<Curriculum & { units: CurriculumUnit[] }> {
    const row = (await c.query<CurriculumRow>(`${CURRICULUM_SELECT} WHERE c.id = $1`, [id]))
      .rows[0];
    if (!row) throw new ProblemException(HttpStatus.NOT_FOUND, 'Curriculum not found');
    const { rows } = await c.query<CurriculumUnit>(
      `SELECT id AS unit_id, position, title, objectives, technique_refs
         FROM curriculum_unit WHERE curriculum_id = $1 ORDER BY position`,
      [id],
    );
    return { ...toCurriculum(row), units: rows };
  }
}
