import { Controller, Get } from '@nestjs/common';
import { Actor } from '../auth/decorators';
import { DatabaseService } from '../db/database.service';

/** Local "today" of the demo region, as in the history (see history.controller.ts). */
const TIMEZONE = 'America/Bogota';

export interface GuardianAcademy {
  affiliation_id: string;
  academy_name: string;
  status: string;
  is_primary: boolean;
  /**
   * The latest participation consent the minor has with this academy. 'none' if never given.
   * `effective` is what the academy's access actually depends on (granted and not expired).
   */
  consent: {
    /** The latest consent, to revoke it with POST /v1/consents/{id}/revoke. */
    consent_id: string | null;
    status: 'granted' | 'revoked' | 'expired' | 'none';
    expires_at: string | null;
    effective: boolean;
  };
}

export interface GuardianMinor {
  identity_id: string;
  display_name: string;
  academies: GuardianAcademy[];
  /** Current rank per discipline, from approved graduations only. */
  ranks: {
    discipline_code: string;
    scheme_code: string;
    level_code: string;
    stripes: number;
    since: string | null;
  }[];
  classes_30d: number;
  last_class_on: string | null;
  open_goals: number;
  achieved_goals: number;
  competitions: number;
  verified_competitions: number;
  /** Journal entries currently shared with at least one academy (the rest stay private). */
  shared_entries: number;
}

/**
 * D03-14 (limited) and US12: what a verified guardian needs about each minor in one place.
 * Subject side, no tenant context: RLS shows only the minors the caller is the verified guardian
 * of, and only what the guardian could already read one by one (affiliations, consents, ranks,
 * attendance, goals and the minor's journal). Read-only; nothing here is public or promotes
 * anyone. Supervised messaging waits for the messaging module.
 */
@Controller('v1/me')
export class GuardianPanelController {
  constructor(private readonly db: DatabaseService) {}

  @Get('guardian')
  async minors(@Actor() actor: { accountId: string }): Promise<{ minors: GuardianMinor[] }> {
    return this.db.withContext({ accountId: actor.accountId }, async (c) => {
      const { rows } = await c.query<
        Omit<GuardianMinor, 'last_class_on' | 'ranks' | 'academies'> & {
          last_class_on: string | null;
          ranks: (GuardianMinor['ranks'][number] & { since: string | null })[];
          academies: (Omit<GuardianAcademy, 'consent'> & {
            consent_id: string | null;
            consent_status: 'granted' | 'revoked' | null;
            expires_at: string | null;
            effective: boolean;
          })[];
        }
      >(
        `SELECT mi.id AS identity_id, mi.display_name,
                coalesce((SELECT json_agg(json_build_object(
                            'affiliation_id', af.id, 'academy_name', a.name, 'status', af.status,
                            'is_primary', af.is_primary, 'consent_id', lc.id,
                            'consent_status', lc.status,
                            'expires_at', lc.expires_at,
                            'effective', app.has_consent(af.identity_id, af.tenant_id,
                                                         'minor_tenant_participation'))
                            ORDER BY af.is_primary DESC, a.name)
                            FROM affiliation af
                            JOIN academy a ON a.id = af.academy_id
                            LEFT JOIN LATERAL (
                              SELECT co.id, co.status, co.expires_at FROM consent co
                               WHERE co.subject_identity_id = af.identity_id
                                 AND co.tenant_id = af.tenant_id
                                 AND co.scope = 'minor_tenant_participation'
                               ORDER BY co.granted_at DESC LIMIT 1) lc ON true
                           WHERE af.identity_id = mi.id), '[]') AS academies,
                coalesce((SELECT json_agg(json_build_object(
                            'discipline_code', d.discipline_code, 'scheme_code', cr.scheme_code,
                            'level_code', cr.level_code, 'stripes', cr.stripes, 'since', cr.since)
                            ORDER BY d.discipline_code)
                            FROM (SELECT DISTINCT discipline_code FROM rank_record
                                   WHERE identity_id = mi.id) d
                            CROSS JOIN LATERAL app.current_rank(mi.id, d.discipline_code) cr),
                         '[]') AS ranks,
                (SELECT count(*)::int FROM attendance at
                   JOIN affiliation af ON af.id = at.affiliation_id
                   JOIN class_session s ON s.id = at.session_id
                  WHERE af.identity_id = mi.id AND at.status = 'confirmed'
                    AND (s.starts_at AT TIME ZONE $2)::date
                        >= (now() AT TIME ZONE $2)::date - 30) AS classes_30d,
                (SELECT to_char(max(s.starts_at AT TIME ZONE $2), 'YYYY-MM-DD') FROM attendance at
                   JOIN affiliation af ON af.id = at.affiliation_id
                   JOIN class_session s ON s.id = at.session_id
                  WHERE af.identity_id = mi.id AND at.status = 'confirmed') AS last_class_on,
                (SELECT count(*)::int FROM goal g
                  WHERE g.identity_id = mi.id AND g.status = 'open') AS open_goals,
                (SELECT count(*)::int FROM goal g
                  WHERE g.identity_id = mi.id AND g.status = 'achieved') AS achieved_goals,
                (SELECT count(*)::int FROM competition_result cr
                  WHERE cr.identity_id = mi.id) AS competitions,
                (SELECT count(*)::int FROM competition_result cr
                   JOIN journal_entry e ON e.id = cr.entry_id
                  WHERE cr.identity_id = mi.id AND EXISTS (
                        SELECT 1 FROM journal_validation v
                         WHERE v.entry_id = e.id AND v.entry_version = e.version))
                  AS verified_competitions,
                (SELECT count(DISTINCT s.entry_id)::int FROM journal_share s
                  WHERE s.identity_id = mi.id AND s.revoked_at IS NULL) AS shared_entries
           FROM martial_identity mi
          WHERE mi.account_id IS DISTINCT FROM $1 AND app.may_act_for(mi.id)
          ORDER BY mi.display_name, mi.id`,
        [actor.accountId, TIMEZONE],
      );
      return {
        minors: rows.map(({ academies, ranks, ...m }) => ({
          ...m,
          academies: academies.map(
            ({ consent_id, consent_status, expires_at, effective, ...a }) => {
              const expired =
                consent_status === 'granted' &&
                expires_at !== null &&
                new Date(expires_at).getTime() <= Date.now();
              return {
                ...a,
                consent: {
                  consent_id,
                  status: consent_status === null ? 'none' : expired ? 'expired' : consent_status,
                  expires_at: expires_at === null ? null : new Date(expires_at).toISOString(),
                  effective,
                },
              };
            },
          ),
          ranks: ranks.map((r) => ({
            ...r,
            since: r.since === null ? null : new Date(r.since).toISOString(),
          })),
        })),
      };
    });
  }
}
