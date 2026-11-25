import { loadContent } from '@mas/knowledge-content';
import type { Locale } from '@mas/design';

/** A technique a unit can reference, titled in the reader's language (server only). */
export interface TechniqueOption {
  id: string;
  title: string;
  family: string;
}

interface RawTechnique {
  id: string;
  family: string;
  seed_title_es?: string | null;
  versions?: Partial<Record<Locale, { title?: string }>>;
}

let cached: RawTechnique[] | null = null;
const techniques = (): RawTechnique[] =>
  (cached ??= (loadContent().techniques as RawTechnique[]).map((t) => ({
    id: t.id,
    family: t.family,
    seed_title_es: t.seed_title_es,
    versions: t.versions,
  })));

const titleOf = (t: RawTechnique, lang: Locale) =>
  t.versions?.[lang]?.title ?? t.versions?.es?.title ?? t.seed_title_es ?? t.id;

/** Techniques grouped by family, families and titles sorted for the reader. */
export function techniqueCatalog(lang: Locale): Map<string, TechniqueOption> {
  const all = techniques()
    .map((t) => ({ id: t.id, family: t.family, title: titleOf(t, lang) }))
    .sort((a, b) => a.family.localeCompare(b.family) || a.title.localeCompare(b.title, lang));
  return new Map(all.map((t) => [t.id, t]));
}

/** Titles for the ids a unit references; unknown ids are shown as they are. */
export const techniqueTitles = (lang: Locale, ids: string[]): string[] => {
  const catalog = techniqueCatalog(lang);
  return ids.map((id) => catalog.get(id)?.title ?? id);
};

interface RawPosition {
  id: string;
  name?: Partial<Record<Locale, string>>;
}

/** Positions a sparring round can name, in the reader's language (server only). */
export function positionCatalog(lang: Locale): { id: string; name: string }[] {
  return (loadContent().positions as RawPosition[])
    .map((p) => ({ id: p.id, name: p.name?.[lang] ?? p.name?.es ?? p.id }))
    .sort((a, b) => a.name.localeCompare(b.name, lang));
}
