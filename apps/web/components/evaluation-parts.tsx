import { t, type Locale, type MessageKey } from '@mas/design';
import type { Evaluation, RubricCriterion } from '../lib/evaluations';

/** The outcome of the last write, from ?r=saved|error:<reason>. */
export function Outcome({ lang, result }: { lang: Locale; result: string | null }) {
  if (result === 'saved') return <p role="status">{t(lang, 'session.saved')}</p>;
  if (result?.startsWith('error:'))
    return (
      <p role="alert">
        {t(lang, 'error.generic', { reason: decodeURIComponent(result.slice(6)) })}
      </p>
    );
  return null;
}

/** One 1..scale_max choice per criterion; the action reads score_<criterion_id>. */
export function ScoreInputs({
  lang,
  criteria,
  scaleMax,
}: {
  lang: Locale;
  criteria: RubricCriterion[];
  scaleMax: number;
}) {
  const levels = Array.from({ length: scaleMax }, (_, i) => i + 1);
  return (
    <>
      {criteria.map((c) => (
        <fieldset key={c.criterion_id}>
          <legend>
            {c.position}. {c.title} · {t(lang, `dim.${c.dimension}` as MessageKey)}
          </legend>
          {c.description ? <p>{c.description}</p> : null}
          <input type="hidden" name="criterion_ids" value={c.criterion_id} />
          {levels.map((n) => (
            <label key={n} className="mas-check">
              <input type="radio" name={`score_${c.criterion_id}`} value={n} required /> {n}
            </label>
          ))}
        </fieldset>
      ))}
    </>
  );
}

export function ScoreList({ lang, e }: { lang: Locale; e: Evaluation }) {
  return (
    <ul>
      {e.scores.map((s) => (
        <li key={s.criterion_id}>
          {t(lang, 'ev.score', { title: s.title, score: s.score, max: e.scale_max })} ·{' '}
          {t(lang, `dim.${s.dimension}` as MessageKey)}
        </li>
      ))}
    </ul>
  );
}

export const evStatus = (lang: Locale, s: Evaluation['status']) =>
  t(lang, `evs.${s}` as MessageKey);
