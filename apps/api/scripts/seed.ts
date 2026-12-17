/**
 * Loads synthetic demo data (fictitious only). Runs as the migration role and only touches
 * demo tenants / ids from demo-data.json. Refuses outside local|test|demo.
 *
 * Reset semantics (US21): mutable demo state (affiliations, roles, outbox, idempotency keys) is
 * rebuilt; accounts and organizations are upserted, never deleted, because the append-only
 * audit log references them. Audit history of the demo is kept on purpose.
 */
import { signerFromSecretMultibase } from '@mas/vc';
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
    const demoIdentities = [
      ...(data.personas as Persona[]).flatMap((p) => (p.identity ? [p.identity.id] : [])),
      ...data.managedIdentities.map((m) => m.id),
    ];
    // Diary and sparring (E02-03) belong to the subject, not a tenant: deleted for the demo
    // identities only; rounds, shares and validations go with each entry. First: entries
    // may point at goals deleted below.
    await db.query('DELETE FROM journal_entry WHERE identity_id = ANY($1)', [demoIdentities]);
    // Prior history (E01-02) also belongs to the subject; evidence, shares and attestations go
    // with each claim. Demo claims carry links only, so no stored files are left behind.
    await db.query('DELETE FROM history_claim WHERE identity_id = ANY($1)', [demoIdentities]);
    // Lineage (E01-02 part 2) is global and opt-in: statements touching a demo identity go first
    // (sources with them), then the demo profiles.
    await db.query(
      `DELETE FROM lineage_edge
        WHERE teacher_identity_id = ANY($1) OR student_identity_id = ANY($1)`,
      [demoIdentities],
    );
    await db.query('DELETE FROM lineage_profile WHERE identity_id = ANY($1)', [demoIdentities]);
    // Graduations and goals (E02-02): decided promotions are history; the demo reset is the one
    // sanctioned delete, for demo tenants only and inside this transaction.
    await db.query("SELECT set_config('app.demo_reset', 'on', true)");
    // Credentials (E01-03) are history too and point at the promotions: same sanctioned delete.
    // Anchor proofs go first; a batch left with no proof is dropped (its root may stay on chain).
    await db.query(
      'DELETE FROM credential_anchor WHERE credential_id IN (SELECT id FROM credential WHERE tenant_id = ANY($1))',
      [demoTenants],
    );
    await db.query(
      'DELETE FROM anchor_batch b WHERE NOT EXISTS (SELECT 1 FROM credential_anchor ca WHERE ca.batch_id = b.id)',
    );
    await db.query('DELETE FROM credential WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query('DELETE FROM rank_record WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query('DELETE FROM promotion WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query('DELETE FROM goal WHERE tenant_id = ANY($1)', [demoTenants]);
    // Personal goals have no tenant: deleted for the demo identities only.
    await db.query('DELETE FROM goal WHERE tenant_id IS NULL AND identity_id = ANY($1)', [
      demoIdentities,
    ]);
    // Evaluations and rubrics (E02-02): scores are append-only and published criteria frozen
    // for every role; same sanctioned demo-only rewrite.
    await db.query('DELETE FROM evaluation_private WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query('ALTER TABLE evaluation_score DISABLE TRIGGER evaluation_score_append_only');
    await db.query('DELETE FROM evaluation_score WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query('ALTER TABLE evaluation_score ENABLE TRIGGER evaluation_score_append_only');
    await db.query('DELETE FROM evaluation WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query('ALTER TABLE rubric_criterion DISABLE TRIGGER rubric_criterion_guard');
    await db.query('DELETE FROM rubric_criterion WHERE tenant_id = ANY($1)', [demoTenants]);
    await db.query('ALTER TABLE rubric_criterion ENABLE TRIGGER rubric_criterion_guard');
    await db.query('DELETE FROM rubric WHERE tenant_id = ANY($1)', [demoTenants]);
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
    // one that started 10 minutes ago, one tomorrow and one yesterday (No-Gi) with an attendance.
    for (const o of data.organizations) {
      const owner = (data.personas as Persona[]).find(
        (p) => p.tenant === o.key && (p.roles as readonly string[]).includes('owner'),
      );
      if (!owner) throw new Error(`Owner missing for ${o.key}`);
      for (const sess of data.sessions) {
        await db.query(
          `INSERT INTO class_session (id, tenant_id, academy_id, branch_id, title, starts_at, ends_at,
                                      capacity, created_by, modality)
           VALUES ($1, $2, $3, $4, $5, now() + make_interval(mins => $6),
                   now() + make_interval(mins => $6 + $7), $8, $9, $10)`,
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
            sess.modality,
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
    // A published synthetic rubric per demo academy, and one official evaluation of the demo
    // student waiting for the owner's decision (E02-02).
    const rb = data.rubric;
    for (const o of data.organizations) {
      const owner = (data.personas as Persona[]).find(
        (p) => p.tenant === o.key && (p.roles as readonly string[]).includes('owner'),
      )!;
      const rubricId = `${o.id.slice(0, 2)}${rb.idSuffix}`;
      await db.query(
        `INSERT INTO rubric (id, tenant_id, academy_id, title, scale_max, is_synthetic, created_by)
         VALUES ($1, $2, $3, $4, $5, true, $6)`,
        [rubricId, o.id, o.academy.id, rb.title, rb.scaleMax, owner.accountId],
      );
      for (const [i, cr] of rb.criteria.entries())
        await db.query(
          `INSERT INTO rubric_criterion (tenant_id, rubric_id, position, dimension, title, technique_refs)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [o.id, rubricId, i + 1, cr.dimension, cr.title, cr.technique_refs],
        );
      await db.query(`UPDATE rubric SET status = 'published', published_at = now() WHERE id = $1`, [
        rubricId,
      ]);
    }
    {
      const ev = rb.pendingEvaluation;
      const p = (data.personas as Persona[]).find((x) => x.key === ev.persona);
      const author = (data.personas as Persona[]).find((x) => x.key === ev.evaluator);
      if (!p?.identity || !author) throw new Error('Unknown evaluation persona');
      const o = org(p.tenant);
      const rubricId = `${o.id.slice(0, 2)}${rb.idSuffix}`;
      // The insert guards check the author against the transaction's account.
      await db.query(`SELECT set_config('app.account_id', $1, true)`, [author.accountId]);
      const id = (
        await db.query<{ id: string }>(
          `INSERT INTO evaluation (tenant_id, academy_id, rubric_id, affiliation_id, kind, status,
                                   author_account_id, comment, evidence)
           SELECT $1, $2, $3, af.id, 'official', 'submitted', $4, $5, $6
             FROM affiliation af WHERE af.tenant_id = $1 AND af.identity_id = $7
           RETURNING id`,
          [o.id, o.academy.id, rubricId, author.accountId, ev.comment, ev.evidence, p.identity.id],
        )
      ).rows[0]!.id;
      await db.query(
        `INSERT INTO evaluation_score (evaluation_id, rubric_id, criterion_id, tenant_id, score)
         SELECT $1, $2, rc.id, $3, ($4::int[])[rc.position]
           FROM rubric_criterion rc WHERE rc.rubric_id = $2`,
        [id, rubricId, o.id, ev.scores],
      );
      await db.query(
        `INSERT INTO evaluation_private (evaluation_id, tenant_id, recommendation, indicators, updated_by)
         VALUES ($1, $2, 'not_yet', 'Asistencia constante; revisar control de brazo en la próxima evaluación.', $3)`,
        [id, o.id, author.accountId],
      );
      await db.query(`SELECT set_config('app.account_id', '', true)`);
    }
    {
      // An earlier evaluation a master approved, the graduation it supports and a teacher's goal.
      // The guards check the acting account and its tenant role, as the API would.
      const ev = rb.approvedEvaluation;
      const gr = data.graduation;
      const who = (key: string) => {
        const x = (data.personas as Persona[]).find((p) => p.key === key);
        if (!x) throw new Error(`Unknown persona ${key}`);
        return x;
      };
      const p = who(ev.persona);
      const o = org(p.tenant);
      const rubricId = `${o.id.slice(0, 2)}${rb.idSuffix}`;
      const act = (key: string) =>
        db.query(
          `SELECT set_config('app.account_id', $1, true), set_config('app.tenant_id', $2, true)`,
          [who(key).accountId, o.id],
        );
      const affiliationId = (
        await db.query<{ id: string }>(
          'SELECT id FROM affiliation WHERE tenant_id = $1 AND identity_id = $2',
          [o.id, p.identity!.id],
        )
      ).rows[0]!.id;
      await act(ev.evaluator);
      const id = (
        await db.query<{ id: string }>(
          `INSERT INTO evaluation (tenant_id, academy_id, rubric_id, affiliation_id, kind, status,
                                   author_account_id, comment, evidence, created_at)
           VALUES ($1, $2, $3, $4, 'official', 'submitted', $5, $6, $7, now() - interval '30 days')
           RETURNING id`,
          [
            o.id,
            o.academy.id,
            rubricId,
            affiliationId,
            who(ev.evaluator).accountId,
            ev.comment,
            ev.evidence,
          ],
        )
      ).rows[0]!.id;
      await db.query(
        `INSERT INTO evaluation_score (evaluation_id, rubric_id, criterion_id, tenant_id, score)
         SELECT $1, $2, rc.id, $3, ($4::int[])[rc.position]
           FROM rubric_criterion rc WHERE rc.rubric_id = $2`,
        [id, rubricId, o.id, ev.scores],
      );
      await db.query(
        `INSERT INTO evaluation_private (evaluation_id, tenant_id, recommendation, indicators, updated_by)
         VALUES ($1, $2, 'ready', 'Lista para la segunda franja.', $3)`,
        [id, o.id, who(ev.evaluator).accountId],
      );
      await act(ev.approvedBy);
      await db.query(
        `UPDATE evaluation SET status = 'approved', decided_by = $2, decided_at = now()
          WHERE id = $1`,
        [id, who(ev.approvedBy).accountId],
      );
      const pr = gr.promotion;
      await act(pr.proposedBy);
      const promotionId = (
        await db.query<{ id: string }>(
          `INSERT INTO promotion (tenant_id, affiliation_id, identity_id, discipline_code, evaluation_id,
                                  scheme_code, level_code, stripes, proposed_by)
           VALUES ($1, $2, $3, 'bjj', $4, $5, $6, $7, $8) RETURNING id`,
          [
            o.id,
            affiliationId,
            p.identity!.id,
            id,
            pr.scheme,
            pr.level,
            pr.stripes,
            who(pr.proposedBy).accountId,
          ],
        )
      ).rows[0]!.id;
      await act(pr.decidedBy);
      await db.query(
        `UPDATE promotion SET status = 'approved', decided_by = $2, decided_at = now(),
                version = version + 1 WHERE id = $1`,
        [promotionId, who(pr.decidedBy).accountId],
      );
      const g = gr.goal;
      await db.query(
        `INSERT INTO goal (identity_id, tenant_id, affiliation_id, source, title, technique_refs, created_by)
         VALUES ($1, $2, $3, 'instructor', $4, $5, $6)`,
        [
          p.identity!.id,
          o.id,
          affiliationId,
          g.title,
          g.technique_refs,
          who(g.createdBy).accountId,
        ],
      );
      await db.query(
        `SELECT set_config('app.account_id', '', true), set_config('app.tenant_id', '', true)`,
      );
    }
    type JournalSeed = {
      id: string;
      persona: string;
      kind: string;
      modality: string;
      daysAgo: number;
      title?: string;
      notes?: string;
      tags: string[];
      technique_refs?: string[];
      shareWith?: string;
      validatedBy?: string;
      rounds?: { minutes: number; partner_label?: string; result: string; positions?: string[] }[];
    };
    for (const e of data.journal.entries as JournalSeed[]) {
      // Synthetic diary and sparring; one round is shared with the academy and validated there.
      const p = (data.personas as Persona[]).find((x) => x.key === e.persona);
      if (!p?.identity) throw new Error(`Unknown journal persona ${e.persona}`);
      await db.query(
        `INSERT INTO journal_entry (id, identity_id, kind, modality, occurred_on, title, notes, tags,
                                    technique_refs, created_by, updated_by)
         VALUES ($1, $2, $3, $4, current_date - $5::int, $6, $7, $8, $9, $10, $10)`,
        [
          e.id,
          p.identity.id,
          e.kind,
          e.modality,
          e.daysAgo,
          e.title ?? null,
          e.notes ?? null,
          e.tags,
          e.technique_refs ?? [],
          p.accountId,
        ],
      );
      for (const [i, r] of (e.rounds ?? []).entries())
        await db.query(
          `INSERT INTO sparring_round (entry_id, identity_id, round_no, minutes, partner_label, result,
                                       positions)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            e.id,
            p.identity.id,
            i + 1,
            r.minutes,
            r.partner_label ?? null,
            r.result,
            r.positions ?? [],
          ],
        );
      if (e.shareWith) {
        const o = org(e.shareWith);
        await db.query(
          `INSERT INTO journal_share (entry_id, identity_id, tenant_id, affiliation_id, shared_by)
           SELECT $1, $2, $3, af.id, $4 FROM affiliation af
            WHERE af.tenant_id = $3 AND af.identity_id = $2`,
          [e.id, p.identity.id, o.id, p.accountId],
        );
        const v = (data.personas as Persona[]).find((x) => x.key === e.validatedBy);
        if (!v) throw new Error(`Unknown validator ${e.validatedBy}`);
        await db.query(
          `SELECT set_config('app.account_id', $1, true), set_config('app.tenant_id', $2, true)`,
          [v.accountId, o.id],
        );
        await db.query(
          `INSERT INTO journal_validation (entry_id, tenant_id, entry_version, identity_id, validated_by)
           VALUES ($1, $2, 1, $3, $4)`,
          [e.id, o.id, p.identity.id, v.accountId],
        );
        await db.query(
          `SELECT set_config('app.account_id', '', true), set_config('app.tenant_id', '', true)`,
        );
      }
    }
    type HistorySeed = {
      id: string;
      persona: string;
      kind: 'rank' | 'training';
      rank?: { scheme_code: string; level_code: string; stripes: number };
      awarded_on?: string;
      started_on?: string;
      ended_on?: string;
      academy_label?: string;
      master_label?: string;
      country_code?: string;
      notes?: string;
      link?: string;
      shareWith?: string;
      attestations?: [string, string][];
    };
    for (const h of data.history.claims as HistorySeed[]) {
      // Synthetic prior history: one verified period, one corroborated rank and one only declared.
      const p = (data.personas as Persona[]).find((x) => x.key === h.persona);
      if (!p?.identity) throw new Error(`Unknown history persona ${h.persona}`);
      await db.query(
        `INSERT INTO history_claim (id, identity_id, kind, discipline_code, scheme_code, level_code,
                                    stripes, awarded_on, started_on, ended_on, academy_label,
                                    master_label, country_code, notes, created_by, updated_by)
         VALUES ($1, $2, $3, 'bjj', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)`,
        [
          h.id,
          p.identity.id,
          h.kind,
          h.rank?.scheme_code ?? null,
          h.rank?.level_code ?? null,
          h.rank?.stripes ?? null,
          h.awarded_on ?? null,
          h.started_on ?? null,
          h.ended_on ?? null,
          h.academy_label ?? null,
          h.master_label ?? null,
          h.country_code ?? null,
          h.notes ?? null,
          p.accountId,
        ],
      );
      if (h.link)
        await db.query(
          `INSERT INTO history_evidence (id, claim_id, identity_id, kind, url, created_by)
           VALUES (gen_random_uuid(), $1, $2, 'link', $3, $4)`,
          [h.id, p.identity.id, h.link, p.accountId],
        );
      if (!h.shareWith) continue;
      const o = org(h.shareWith);
      await db.query(
        `INSERT INTO history_share (claim_id, identity_id, tenant_id, affiliation_id, shared_by)
         SELECT $1, $2, $3, af.id, $4 FROM affiliation af
          WHERE af.tenant_id = $3 AND af.identity_id = $2`,
        [h.id, p.identity.id, o.id, p.accountId],
      );
      for (const [key, kind] of h.attestations ?? []) {
        const a = (data.personas as Persona[]).find((x) => x.key === key);
        if (!a) throw new Error(`Unknown attester ${key}`);
        await db.query(
          `SELECT set_config('app.account_id', $1, true), set_config('app.tenant_id', $2, true)`,
          [a.accountId, o.id],
        );
        await db.query(
          `INSERT INTO history_attestation (claim_id, tenant_id, claim_version, kind, identity_id,
                                            attested_by)
           VALUES ($1, $2, 1, $3, $4, $5)`,
          [h.id, o.id, kind, p.identity.id, a.accountId],
        );
        await db.query(
          `SELECT set_config('app.account_id', '', true), set_config('app.tenant_id', '', true)`,
        );
      }
    }
    type LineageSeed = {
      id: string;
      teacher: string;
      student: string;
      relation: 'trained_under' | 'promoted_by';
      started_on?: string;
      ended_on?: string;
      scheme_code?: string;
      level_code?: string;
      promoted_on?: string;
      proposedBy: string;
      confirmed: boolean;
      sources: {
        id: string;
        by: string;
        kind: 'link' | 'citation';
        url?: string;
        citation?: string;
        label?: string;
      }[];
    };
    const who = (key: string) => {
      const p = (data.personas as Persona[]).find((x) => x.key === key);
      if (!p?.identity) throw new Error(`Unknown lineage persona ${key}`);
      return { accountId: p.accountId, identityId: p.identity.id, name: p.name };
    };
    // Lineage checks run as the person acting (may_act_for), so the seed sets each one in turn.
    const actAs = (accountId: string) =>
      db.query(
        `SELECT set_config('app.account_id', $1, true), set_config('app.tenant_id', '', true)`,
        [accountId],
      );
    for (const key of data.lineage.profiles) {
      const p = who(key);
      await db.query(
        `INSERT INTO lineage_profile (identity_id, display_name, created_by, updated_by)
         VALUES ($1, $2, $3, $3)`,
        [p.identityId, p.name, p.accountId],
      );
    }
    for (const e of data.lineage.edges as LineageSeed[]) {
      // Synthetic lineage: three confirmed statements (two with sources) and one waiting.
      const teacher = who(e.teacher);
      const student = who(e.student);
      const proposer = who(e.proposedBy);
      await actAs(proposer.accountId);
      await db.query(
        `INSERT INTO lineage_edge (id, discipline_code, teacher_identity_id, student_identity_id,
                                   relation, started_on, ended_on, scheme_code, level_code,
                                   promoted_on, proposed_by_identity, proposed_by)
         VALUES ($1, 'bjj', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          e.id,
          teacher.identityId,
          student.identityId,
          e.relation,
          e.started_on ?? null,
          e.ended_on ?? null,
          e.scheme_code ?? null,
          e.level_code ?? null,
          e.promoted_on ?? null,
          proposer.identityId,
          proposer.accountId,
        ],
      );
      if (e.confirmed) {
        const other = proposer.identityId === teacher.identityId ? student : teacher;
        await actAs(other.accountId);
        await db.query(
          `UPDATE lineage_edge SET status = 'confirmed', version = version + 1,
                  teacher_confirmed_at = coalesce(teacher_confirmed_at, now()),
                  student_confirmed_at = coalesce(student_confirmed_at, now())
            WHERE id = $1`,
          [e.id],
        );
      }
      for (const s of e.sources) {
        const by = who(s.by);
        await db.query(
          `INSERT INTO lineage_source (id, edge_id, added_by_identity, added_by, kind, url,
                                       citation, label)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            s.id,
            e.id,
            by.identityId,
            by.accountId,
            s.kind,
            s.url ?? null,
            s.citation ?? null,
            s.label ?? null,
          ],
        );
      }
    }
    await db.query(`SELECT set_config('app.account_id', '', true)`);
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
    await registerIssuerKey(db, env);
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

/**
 * Publishes the public half of ISSUER_SIGNING_KEY as the active issuer key (E01-03, ADR-016).
 * A different key than the active one is a rotation: the old key is retired (kept, so the
 * credentials it signed still verify) and the new one becomes active. A retired key never returns.
 */
async function registerIssuerKey(db: Client, env: string): Promise<void> {
  const secret = process.env.ISSUER_SIGNING_KEY?.trim();
  if (!secret) {
    console.log('ISSUER_SIGNING_KEY not set: credential issuing stays off');
    return;
  }
  const signer = await signerFromSecretMultibase(secret);
  const known = (
    await db.query<{ retired_at: Date | null }>(
      'SELECT retired_at FROM credential_issuer_key WHERE verification_method = $1',
      [signer.verificationMethod],
    )
  ).rows[0];
  if (known?.retired_at)
    throw new Error(
      'ISSUER_SIGNING_KEY was retired; generate a new one (pnpm --filter @mas/vc keygen)',
    );
  if (known) return;
  await db.query('UPDATE credential_issuer_key SET retired_at = now() WHERE retired_at IS NULL');
  await db.query(
    `INSERT INTO credential_issuer_key (verification_method, issuer_did, public_key_multibase,
                                        environment)
     VALUES ($1, $2, $3, $4)`,
    [signer.verificationMethod, signer.did, signer.publicKeyMultibase, env],
  );
  console.log(`issuer key published: ${signer.did}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
