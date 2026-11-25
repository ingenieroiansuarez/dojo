import { t, type Locale, type MessageKey } from '@mas/design';
import type { TechniqueOption } from '../lib/techniques';

/** Checkbox list of catalogue techniques grouped by family (curriculum units, rubric criteria). */
export function TechniquePicker({
  lang,
  catalog,
  legend,
}: {
  lang: Locale;
  catalog: TechniqueOption[];
  legend: MessageKey;
}) {
  const families = [...new Set(catalog.map((x) => x.family))];
  return (
    <fieldset>
      <legend>{t(lang, legend)}</legend>
      <p>{t(lang, 'curr.techniquesHelp')}</p>
      {families.map((f) => (
        <details key={f}>
          <summary>{t(lang, `family.${f}` as MessageKey)}</summary>
          {catalog
            .filter((x) => x.family === f)
            .map((x) => (
              <label key={x.id} className="mas-check">
                <input type="checkbox" name="technique_refs" value={x.id} /> {x.title}
              </label>
            ))}
        </details>
      ))}
    </fieldset>
  );
}
