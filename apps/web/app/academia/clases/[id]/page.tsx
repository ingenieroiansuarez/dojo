import { randomUUID } from 'node:crypto';
import { notFound, redirect } from 'next/navigation';
import { formatDateTime, t, type Locale, type MessageKey } from '@mas/design';
import { api, ApiError } from '../../../../lib/api';
import { checkinPhase } from '../../../../lib/checkin';
import { requestLocale } from '../../../../lib/locale';
import { sessionToken } from '../../../../lib/session';
import { correctAttendance, recordManual } from '../actions';
import { planSession } from '../../curriculos/actions';
import type { CurriculumDetail, CurriculumSummary } from '../../../../lib/curricula';
import { techniqueTitles } from '../../../../lib/techniques';
import type { SessionSummary } from '../page';
import { RefreshAt } from './refresh-at';
import { RotatingQr } from './rotating-qr';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MANUAL = ['no_device', 'qr_unavailable', 'late_arrival', 'guardian_request', 'other'];
const CORRECTION = ['not_present', 'wrong_person', 'wrong_session', 'duplicate', 'other'];

interface Attendance {
  attendance_id: string;
  affiliation_id: string;
  display_name: string;
  is_minor: boolean;
  status: string;
  method: string;
  manual_reason: string | null;
  correction_reason: string | null;
  version: number;
  recorded_at: string;
}

const label = (lang: Locale, prefix: string, code: string) =>
  t(lang, `${prefix}.${code}` as MessageKey);

export default async function ClassDetail({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const q = await searchParams;
  const tenantId = typeof q.t === 'string' ? q.t : '';
  if (!UUID.test(id) || !UUID.test(tenantId)) notFound();
  const token = await sessionToken();
  if (!token) redirect(`/entrar?next=/academia/clases`);
  const lang = await requestLocale();
  let session: SessionSummary & { attendance: Attendance[] };
  let roster: { affiliation_id: string; display_name: string; status: string }[];
  let roles: string[];
  try {
    [session, roster, roles] = await Promise.all([
      api<SessionSummary & { attendance: Attendance[] }>(`/v1/sessions/${id}`, { token, tenantId }),
      api<{ items: { affiliation_id: string; display_name: string; status: string }[] }>(
        '/v1/students',
        { token, tenantId },
      ).then((r) => r.items.filter((s) => s.status === 'approved')),
      api<{ items: { tenant_id: string; roles: string[] }[] }>('/v1/me/contexts', { token }).then(
        (r) => r.items.find((c) => c.tenant_id === tenantId)?.roles ?? [],
      ),
    ]);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect('/entrar?next=/academia/clases');
    if (e instanceof ApiError && (e.status === 404 || e.status === 403)) notFound();
    throw e;
  }
  const phase = checkinPhase(session);
  const canCorrect = roles.includes('owner') || roles.includes('instructor');
  // Units a planner can choose: published curricula of this class's academy.
  const units = canCorrect
    ? (
        await Promise.all(
          (await api<{ items: CurriculumSummary[] }>('/v1/curricula', { token, tenantId })).items
            .filter(
              (c) =>
                c.scope === 'academy' &&
                c.status === 'published' &&
                c.academy_id === session.academy_id,
            )
            .map((c) =>
              api<CurriculumDetail>(`/v1/curricula/${c.curriculum_id}`, { token, tenantId }),
            ),
        )
      ).flatMap((c) =>
        c.units.map((u) => ({
          value: u.unit_id,
          label: `${c.title} · ${t(lang, 'curr.unit', { position: u.position, title: u.title })}`,
        })),
      )
    : [];
  const plan = session.plan;
  const active = new Set(
    session.attendance.filter((a) => a.status === 'confirmed').map((a) => a.affiliation_id),
  );
  const result = typeof q.r === 'string' ? q.r : null;
  const tz = session.timezone;
  return (
    <main className="mas-root mas-page" lang={lang}>
      <p role="note">{t(lang, 'app.demoBanner')}</p>
      <p>
        <a href="/academia/clases">{t(lang, 'session.back')}</a>
      </p>
      <h1>{session.title}</h1>
      <p>
        {formatDateTime(new Date(session.starts_at), lang, tz)} ·{' '}
        {t(lang, session.modality === 'nogi' ? 'jour.modality.nogi' : 'jour.modality.gi')} ·{' '}
        {session.academy_name} · {session.branch_name} ·{' '}
        {t(lang, 'classes.seats', { taken: session.seats_taken, capacity: session.capacity })}
      </p>
      {result === 'saved' ? <p role="status">{t(lang, 'session.saved')}</p> : null}
      {result?.startsWith('error:') ? (
        <p role="alert">
          {t(lang, 'error.generic', { reason: decodeURIComponent(result.slice(6)) })}
        </p>
      ) : null}

      <h2>{t(lang, 'plan.title')}</h2>
      {plan ? (
        <>
          <p>
            {t(lang, 'plan.unit', {
              curriculum: plan.curriculum_title,
              position: plan.unit_position,
              unit: plan.unit_title,
            })}
          </p>
          {plan.objectives ? <p>{plan.objectives}</p> : null}
          {plan.technique_refs.length > 0 ? (
            <ul>
              {techniqueTitles(lang, plan.technique_refs).map((title, i) => (
                <li key={plan.technique_refs[i]}>{title}</li>
              ))}
            </ul>
          ) : null}
        </>
      ) : (
        <p>{t(lang, 'plan.none')}</p>
      )}
      {canCorrect && (units.length > 0 || plan) ? (
        <form action={planSession} className="mas-form">
          <input type="hidden" name="tenant_id" value={tenantId} />
          <input type="hidden" name="session_id" value={id} />
          <label>
            {t(lang, 'plan.choose')}
            <select name="curriculum_unit_id" defaultValue={plan?.unit_id ?? ''}>
              <option value="">{t(lang, 'plan.noneOption')}</option>
              {units.map((u) => (
                <option key={u.value} value={u.value}>
                  {u.label}
                </option>
              ))}
            </select>
          </label>
          <button type="submit">{t(lang, 'plan.submit')}</button>
        </form>
      ) : null}
      {canCorrect && units.length === 0 ? (
        <p>
          <a href="/academia/curriculos">{t(lang, 'plan.noCurricula')}</a>
        </p>
      ) : null}

      <h2>{t(lang, 'session.qrTitle')}</h2>
      {phase === 'open' ? (
        <RotatingQr lang={lang} tenantId={tenantId} sessionId={id} />
      ) : phase === 'not_yet' ? (
        <p>
          <RefreshAt at={session.checkin_opens_at} />
          {t(lang, 'session.qrClosed', {
            date: formatDateTime(new Date(session.checkin_opens_at), lang, tz),
          })}
        </p>
      ) : phase === 'ended' ? (
        <p>{t(lang, 'session.qrEnded')}</p>
      ) : (
        <p>{t(lang, 'classes.cancelled')}</p>
      )}

      <h2>{t(lang, 'session.attendance')}</h2>
      <p>{t(lang, 'session.minorsHidden')}</p>
      {session.attendance.length === 0 ? <p>{t(lang, 'session.attendanceEmpty')}</p> : null}
      <ul>
        {session.attendance.map((a) => (
          <li key={a.attendance_id}>
            {a.display_name} · {label(lang, 'att', a.status)} · {label(lang, 'method', a.method)}
            {a.manual_reason ? ` (${label(lang, 'manual', a.manual_reason)})` : null}
            {a.correction_reason ? ` (${label(lang, 'correction', a.correction_reason)})` : null} ·
            v{a.version}
            {canCorrect && a.status === 'confirmed' ? (
              <form action={correctAttendance} className="mas-inline">
                <input type="hidden" name="tenant_id" value={tenantId} />
                <input type="hidden" name="session_id" value={id} />
                <input type="hidden" name="attendance_id" value={a.attendance_id} />
                <input type="hidden" name="version" value={a.version} />
                <input type="hidden" name="idempotency_key" value={randomUUID()} />
                <label>
                  {t(lang, 'session.reason')}{' '}
                  <select name="reason" defaultValue="not_present">
                    {CORRECTION.map((r) => (
                      <option key={r} value={r}>
                        {label(lang, 'correction', r)}
                      </option>
                    ))}
                  </select>
                </label>{' '}
                <button type="submit">{t(lang, 'session.correct')}</button>
              </form>
            ) : null}
          </li>
        ))}
      </ul>

      {phase !== 'cancelled' && phase !== 'not_yet' ? (
        <section aria-label={t(lang, 'session.manualTitle')}>
          <h2>{t(lang, 'session.manualTitle')}</h2>
          <form action={recordManual} className="mas-form">
            <input type="hidden" name="tenant_id" value={tenantId} />
            <input type="hidden" name="session_id" value={id} />
            <input type="hidden" name="idempotency_key" value={randomUUID()} />
            <label>
              {t(lang, 'session.student')}
              <select name="affiliation_id" required>
                {roster
                  .filter((s) => !active.has(s.affiliation_id))
                  .map((s) => (
                    <option key={s.affiliation_id} value={s.affiliation_id}>
                      {s.display_name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              {t(lang, 'session.reason')}
              <select name="reason" defaultValue="no_device">
                {MANUAL.map((r) => (
                  <option key={r} value={r}>
                    {label(lang, 'manual', r)}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit">{t(lang, 'session.record')}</button>
          </form>
        </section>
      ) : null}
    </main>
  );
}
