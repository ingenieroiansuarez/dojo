/**
 * Loads synthetic demo data (fictitious only). Runs as the migration role and only touches
 * demo tenants / ids from demo-data.json. Refuses outside local|test|demo.
 *
 * Reset semantics (US21): mutable demo state (affiliations, roles, outbox, idempotency keys) is
 * rebuilt; accounts and organizations are upserted, never deleted, because the append-only
 * audit log references them. Audit history of the demo is kept on purpose.
 */
import { Client } from 'pg';
import data from '../src/demo/demo-data.json';

type Persona = (typeof data.personas)[number] & {
  identity?: {
    id: string;
    minor: boolean;
    affiliation: string;
    primary: boolean;
    affiliationId?: string;
  };
};

async function main(): Promise<void> {
  const env = process.env.MAS_ENV ?? 'local';
  if (!['local', 'test', 'demo'].includes(env))
    throw new Error(`Seeding refused for MAS_ENV=${env}`);
  const url = process.env.DATABASE_MIGRATION_URL;
  if (!url) throw new Error('DATABASE_MIGRATION_URL is required');
  const org = (key: string) => {
    const o = data.organizations.find((x) => x.key === key);
    if (!o) throw new Error(`Unknown org ${key}`);
    return o;
  };
  const demoTenants = data.organizations.map((o) => o.id);

  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query(
      'DELETE FROM inbox WHERE event_id IN (SELECT id FROM outbox WHERE tenant_id = ANY($1))',
      [demoTenants],
    );
    await db.query(
      'DELETE FROM outbox WHERE tenant_id = ANY($1) AND id NOT IN (SELECT event_id FROM outbox_replay)',
      [demoTenants],
    );
    await db.query('DELETE FROM idempotency_key WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query('DELETE FROM role_assignment WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query(
      'DELETE FROM consent WHERE tenant_id = ANY($1) OR guardian_link_id IN (SELECT id FROM guardian_link WHERE tenant_id = ANY($1))',
      [demoTenants],
    );
    await db.query('DELETE FROM guardian_link WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query('DELETE FROM academy_invitation WHERE tenant_id = ANY($1)', [demoTenants]);
    // Attendance history is append-only for every role; a demo reset is the one sanctioned rewrite,
    // limited to demo tenants and to this transaction.
    await db.query('ALTER TABLE attendance_history DISABLE TRIGGER attendance_history_append_only');
    await db.query('DELETE FROM attendance_history WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query('ALTER TABLE attendance_history ENABLE TRIGGER attendance_history_append_only');
    await db.query('DELETE FROM attendance WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query('DELETE FROM class_session_code WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query('DELETE FROM class_session WHERE tenant_id = ANY($1)', [demoTenants]);
    // Units of published curricula are frozen for every role (curriculum_unit_guard); same
    // sanctioned rewrite, for demo tenants and the synthetic universal curriculum only.
    const universalId = data.curricula.universal.id;
    await db.query('ALTER TABLE curriculum_unit DISABLE TRIGGER curriculum_unit_guard');
    await db.query('DELETE FROM curriculum_unit WHERE tenant_id = ANY($1) OR curriculum_id = $2', [
      demoTenants,
      universalId,
    ]);
    await db.query('ALTER TABLE curriculum_unit ENABLE TRIGGER curriculum_unit_guard');
    await db.query('DELETE FROM curriculum WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query('DELETE FROM curriculum WHERE id = $1 AND is_synthetic', [universalId]);
    // Evaluations, scores, private indicators and rubric criteria are append-only or frozen for
    // every role, and decided promotions are history; the demo reset is the one sanctioned
    // rewrite, for demo tenants only and inside this transaction (E02-02).
    await db.query("SELECT set_config('app.demo_reset', 'on', true)");
    await db.query('DELETE FROM promotion WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query('DELETE FROM goal WHERE tenant_id = ANY($1)', [demoTenants]);
    // Personal goals have no tenant: they are deleted for the demo identities only.
    const demoIdentities = [
      ...(data.personas as Persona[]).flatMap((p) => (p.identity ? [p.identity.id] : [])),
      ...data.managedIdentities.map((m) => m.id),
    ];
    await db.query('DELETE FROM goal WHERE tenant_id IS NULL AND identity_id = ANY($1)', [
      demoIdentities,
    ]);
    for (const [table, trigger] of [
      ['evaluation_private', 'evaluation_private_append_only'],
      ['evaluation_score', 'evaluation_score_append_only'],
      ['evaluation', 'evaluation_append_only'],
      ['rubric_criterion', 'rubric_criterion_guard'],
    ] as const) {
      await db.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
      await db.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1)`, [demoTenants]);
      await db.query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
    }
    await db.query('DELETE FROM rubric WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query('DELETE FROM affiliation WHERE tenant_id = ANY($1)', [demoTenants]);

    for (const o of data.organizations) {
      await db.query(
        `INSERT INTO organization (id, name, is_demo) VALUES ($1, $2, true)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, is_demo = true`,
        [o.id, o.name],
      );
      await db.query(
        `INSERT INTO academy (id, tenant_id, name) VALUES ($1, $2, $3)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
        [o.academy.id, o.id, o.academy.name],
      );
      await db.query(
        `INSERT INTO branch (id, tenant_id, academy_id, name) VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
        [o.branch.id, o.id, o.academy.id, o.branch.name],
      );
    }

    const identities: { id: string; account: string | null; name: string; minor: boolean }[] = [];
    const affiliations: {
      id?: string;
      tenant: string;
      academy: string;
      identity: string;
      status: string;
      primary: boolean;
    }[] = [];
    for (const p of data.personas as Persona[]) {
      const o = org(p.tenant);
      await db.query(
        `INSERT INTO account (id, display_name, is_demo) VALUES ($1, $2, true)
         ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name`,
        [p.accountId, p.name],
      );
      for (const role of p.roles) {
        await db.query(
          'INSERT INTO role_assignment (tenant_id, account_id, role) VALUES ($1, $2, $3)',
          [o.id, p.accountId, role],
        );
      }
      if (p.identity) {
        identities.push({
          id: p.identity.id,
          account: p.accountId,
          name: p.name,
          minor: p.identity.minor,
        });
        affiliations.push({
          id: p.identity.affiliationId,
          tenant: o.id,
          academy: o.academy.id,
          identity: p.identity.id,
          status: p.identity.affiliation,
          primary: p.identity.primary,
        });
      }
    }
    for (const m of data.managedIdentities) {
      const o = org(m.tenant);
      identities.push({ id: m.id, account: null, name: m.name, minor: m.minor });
      affiliations.push({
        tenant: o.id,
        academy: o.academy.id,
        identity: m.id,
        status: m.affiliation,
        primary: false,
      });
    }
    // Synthetic consent text (legal review pending). Documents are append-only: never rewritten.
    const consentBody =
      'BORRADOR FICTICIO, sin validez legal. Como acudiente verificado autorizo a esta academia a ' +
      'tratar los datos del menor necesarios para su afiliación, asistencia y progreso deportivo. ' +
      'Puedo revocar este consentimiento en cualquier momento desde la aplicación; al hacerlo la ' +
      'academia deja de ver los datos del menor.';
    await db.query(
      `INSERT INTO consent_document (scope, version, title, body, body_sha256, validity, is_synthetic)
       VALUES ('minor_tenant_participation', 1, 'Participación del menor en la academia (borrador)',
               $1, encode(digest($1, 'sha256'), 'hex'), interval '365 days', true)
       ON CONFLICT (scope, version) DO NOTHING`,
      [consentBody],
    );
    for (const i of identities) {
      await db.query(
        `INSERT INTO martial_identity (id, account_id, display_name, is_minor) VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, is_minor = EXCLUDED.is_minor`,
        [i.id, i.account, i.name, i.minor],
      );
    }
    for (const a of affiliations) {
      await db.query(
        `INSERT INTO affiliation (id, tenant_id, academy_id, identity_id, status, is_primary)
         VALUES (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6)`,
        [a.id ?? null, a.tenant, a.academy, a.identity, a.status, a.primary],
      );
    }
    // Verified guardian links for managed minors (as if staff verified the adult in person).
    for (const m of data.managedIdentities) {
      if (!m.guardian) continue;
      const guardian = (data.personas as Persona[]).find((p) => p.key === m.guardian);
      const verifier = (data.personas as Persona[]).find(
        (p) => p.tenant === m.tenant && (p.roles as readonly string[]).includes('owner'),
      );
      if (!guardian || !verifier) throw new Error(`Guardian or verifier missing for ${m.id}`);
      await db.query(
        `INSERT INTO guardian_link (tenant_id, minor_identity_id, guardian_account_id, code_hash, status,
                                    created_by, expires_at, verified_at)
         VALUES ($1, $2, $3, encode(digest(gen_random_bytes(32), 'sha256'), 'hex'), 'verified',
                 $4, now() + interval '1 day', now())`,
        [org(m.tenant).id, m.id, guardian.accountId, verifier.accountId],
      );
      // The demo guardian has already consented for the minor's academy. The database ties the
      // consent to the guardian's own verified link, so act as the guardian for this statement.
      await db.query(`SELECT set_config('app.account_id', $1, true)`, [guardian.accountId]);
      await db.query(
        `INSERT INTO consent (tenant_id, subject_identity_id, document_id, granted_by)
         SELECT $1, $2, id, $3 FROM consent_document
          WHERE scope = 'minor_tenant_participation' ORDER BY version DESC LIMIT 1`,
        [org(m.tenant).id, m.id, guardian.accountId],
      );
      await db.query(`SELECT set_config('app.account_id', '', true)`);
    }
    // Class sessions relative to now, so a fresh demo always has one open for check-in (E02-01):
    // one that started 10 minutes ago, one tomorrow and one yesterday with an attendance.
    for (const o of data.organizations) {
      const owner = (data.personas as Persona[]).find(
        (p) => p.tenant === o.key && (p.roles as readonly string[]).includes('owner'),
      );
      if (!owner) throw new Error(`Owner missing for ${o.key}`);
      for (const sess of data.sessions) {
        await db.query(
          `INSERT INTO class_session (id, tenant_id, academy_id, branch_id, title, starts_at, ends_at,
                                      capacity, created_by)
           VALUES ($1, $2, $3, $4, $5, now() + make_interval(mins => $6),
                   now() + make_interval(mins => $6 + $7), $8, $9)`,
          [
            `${o.id.slice(0, 2)}${sess.idSuffix}`,
            o.id,
            o.academy.id,
            o.branch.id,
            sess.title,
            sess.startsInMinutes,
            sess.durationMinutes,
            sess.capacity,
            owner.accountId,
          ],
        );
      }
    }
    // A synthetic universal curriculum, and in each demo academy a published copy of it with the
    // open class planned on its first unit (E02-01 part 2).
    const u = data.curricula.universal;
    await db.query(
      `INSERT INTO curriculum (id, title, description, is_synthetic) VALUES ($1, $2, $3, true)`,
      [u.id, u.title, u.description],
    );
    const addUnits = async (curriculumId: string) => {
      for (const [i, unit] of u.units.entries())
        await db.query(
          `INSERT INTO curriculum_unit (curriculum_id, position, title, objectives, technique_refs)
           VALUES ($1, $2, $3, $4, $5)`,
          [curriculumId, i + 1, unit.title, unit.objectives, unit.technique_refs],
        );
    };
    await addUnits(u.id);
    await db.query(
      `UPDATE curriculum SET status = 'published', published_at = now() WHERE id = $1`,
      [u.id],
    );
    const copy = data.curricula.academyCopy;
    for (const o of data.organizations) {
      const owner = (data.personas as Persona[]).find(
        (p) => p.tenant === o.key && (p.roles as readonly string[]).includes('owner'),
      )!;
      const id = `${o.id.slice(0, 2)}${copy.idSuffix}`;
      await db.query(
        `INSERT INTO curriculum (id, tenant_id, academy_id, title, description, based_on,
                                 is_synthetic, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, true, $7)`,
        [id, o.id, o.academy.id, copy.title, u.description, u.id, owner.accountId],
      );
      await addUnits(id);
      await db.query(
        `UPDATE curriculum SET status = 'published', published_at = now() WHERE id = $1`,
        [id],
      );
      await db.query(
        `UPDATE class_session SET curriculum_unit_id =
           (SELECT id FROM curriculum_unit WHERE curriculum_id = $2 AND position = $3)
          WHERE id = $1`,
        [`${o.id.slice(0, 2)}${copy.planSessionIdSuffix}`, id, copy.planUnitPosition],
      );
    }
    for (const a of data.seedAttendance) {
      const p = (data.personas as Persona[]).find((x) => x.key === a.persona);
      const recorder = (data.personas as Persona[]).find((x) => x.key === a.recordedBy);
      if (!p?.identity || !recorder) throw new Error(`Unknown attendance persona ${a.persona}`);
      const o = org(p.tenant);
      await db.query(
        `INSERT INTO attendance (tenant_id, session_id, affiliation_id, status, method, manual_reason, recorded_by)
         SELECT $1, $2, af.id, 'confirmed', 'manual', 'other', $3
           FROM affiliation af WHERE af.tenant_id = $1 AND af.identity_id = $4`,
        [o.id, `${o.id.slice(0, 2)}${a.sessionIdSuffix}`, recorder.accountId, p.identity.id],
      );
    }
    // E02-02: a synthetic rubric per demo academy and, in tenant A, one official evaluation with
    // its private indicator, an approved graduation decided by the master and an instructor goal.
    const ev = data.evaluations;
    const account = (key: string) => {
      const p = (data.personas as Persona[]).find((x) => x.key === key);
      if (!p) throw new Error(`Unknown persona ${key}`);
      return p;
    };
    for (const o of data.organizations) {
      const rubricId = `${o.id.slice(0, 2)}${ev.rubric.idSuffix}`;
      const creator = (data.personas as Persona[]).find(
        (p) => p.tenant === o.key && (p.roles as string[]).includes('owner'),
      );
      if (!creator) throw new Error(`No owner for ${o.key}`);
      await db.query(
        `INSERT INTO rubric (id, tenant_id, academy_id, title, description, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [rubricId, o.id, o.academy.id, ev.rubric.title, ev.rubric.description, creator.accountId],
      );
      for (const [i, cr] of ev.rubric.criteria.entries())
        await db.query(
          `INSERT INTO rubric_criterion (tenant_id, rubric_id, position, dimension, title, description, scale_max)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [o.id, rubricId, i + 1, cr.dimension, cr.title, cr.description, cr.scale_max],
        );
    }
    {
      const se = ev.seedEvaluation;
      const student = account(se.persona);
      const o = org(student.tenant);
      const rubricId = `${o.id.slice(0, 2)}${ev.rubric.idSuffix}`;
      const affiliationId = (
        await db.query<{ id: string }>(
          'SELECT id FROM affiliation WHERE tenant_id = $1 AND identity_id = $2',
          [o.id, student.identity!.id],
        )
      ).rows[0]!.id;
      const evaluationId = (
        await db.query<{ id: string }>(
          `INSERT INTO evaluation (tenant_id, affiliation_id, rubric_id, kind, comment, evaluator_account_id)
           VALUES ($1, $2, $3, 'official', $4, $5) RETURNING id`,
          [o.id, affiliationId, rubricId, se.comment, account(se.evaluator).accountId],
        )
      ).rows[0]!.id;
      await db.query(
        `INSERT INTO evaluation_score (evaluation_id, tenant_id, rubric_id, criterion_id, score)
         SELECT $1, $2, $3, c.id, ($4::int[])[c.position]
           FROM rubric_criterion c WHERE c.rubric_id = $3`,
        [evaluationId, o.id, rubricId, se.scores],
      );
      await db.query(
        `INSERT INTO evaluation_private (evaluation_id, tenant_id, recommendation, created_by)
         VALUES ($1, $2, $3, $4)`,
        [evaluationId, o.id, se.recommendation, account(se.evaluator).accountId],
      );
      const sp = ev.seedPromotion;
      const promotionId = (
        await db.query<{ id: string }>(
          `INSERT INTO promotion (tenant_id, affiliation_id, identity_id, discipline_code, evaluation_id,
                                  scheme_code, level_code, stripes, proposed_by)
           VALUES ($1, $2, $3, 'bjj', $4, $5, $6, $7, $8) RETURNING id`,
          [
            o.id,
            affiliationId,
            student.identity!.id,
            evaluationId,
            sp.scheme,
            sp.level,
            sp.stripes,
            account(sp.proposedBy).accountId,
          ],
        )
      ).rows[0]!.id;
      await db.query(
        `UPDATE promotion SET status = 'approved', decided_by = $2, decided_at = now(),
                version = version + 1 WHERE id = $1`,
        [promotionId, account(sp.decidedBy).accountId],
      );
      const sg = ev.seedGoal;
      await db.query(
        `INSERT INTO goal (identity_id, tenant_id, affiliation_id, source, title, technique_refs, created_by)
         VALUES ($1, $2, $3, 'instructor', $4, $5, $6)`,
        [
          student.identity!.id,
          o.id,
          affiliationId,
          sg.title,
          sg.technique_refs,
          account(sg.createdBy).accountId,
        ],
      );
    }
    await db.query('COMMIT');
    console.log(
      `seeded ${data.organizations.length} demo tenants, ${data.personas.length} personas`,
    );
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    await db.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
