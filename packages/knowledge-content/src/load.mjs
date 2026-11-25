// Loaders for the Knowledge V1 content package. Zero dependencies (node:fs only).
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const LANGUAGES = ['es', 'en', 'pt'];

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

/** @param {string} [root] */
export function loadContent(root = join(PACKAGE_ROOT, 'data')) {
  const sources = readJson(join(root, 'sources.json')).sources;
  const positions = readJson(join(root, 'positions.json')).positions;
  const edges = readJson(join(root, 'edges.json')).edges;
  const techniques = readdirSync(join(root, 'techniques'))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .flatMap((f) =>
      readJson(join(root, 'techniques', f)).techniques.map((t) => ({ ...t, _file: f })),
    );
  const articlesDir = join(root, 'articles');
  const articles = readdirSync(articlesDir)
    .filter((d) => statSync(join(articlesDir, d)).isDirectory())
    .sort()
    .map((d) => {
      const meta = readJson(join(articlesDir, d, 'meta.json'));
      const body = {};
      for (const lang of LANGUAGES) {
        const p = join(articlesDir, d, `${lang}.md`);
        body[lang] = existsSync(p) ? readFileSync(p, 'utf8') : null;
      }
      return { ...meta, _dir: d, body };
    });
  const catalogPath = join(root, 'catalog', 'catalog.json');
  const catalog = existsSync(catalogPath)
    ? readJson(catalogPath)
    : { positions_extra: [], entries: [] };
  return { sources, positions, edges, techniques, articles, catalog };
}

/**
 * Content a pedagogical RAG corpus may index (ai.md: only reviewed, authorized sources).
 * A language version qualifies only when the item AND that translation were approved by a human reviewer.
 */
const AI_REVIEWER = /(claude|gpt|openai|anthropic|llm|\bai\b|\bia\b|bot|assistant|asistente)/i;
const humanApproved = (r) =>
  Boolean(r) &&
  typeof r.reviewer === 'string' &&
  r.reviewer.trim().length > 0 &&
  !AI_REVIEWER.test(r.reviewer) &&
  typeof r.reviewed_at === 'string' &&
  /^\d{4}-\d{2}-\d{2}/.test(r.reviewed_at);

export function ragEligible(content) {
  const ok = (item) =>
    item.status === 'published' &&
    item.visibility !== 'editorial_only' &&
    item.review?.decision === 'approved' &&
    humanApproved(item.review);
  const docs = [];
  for (const t of content.techniques) {
    if (!ok(t)) continue;
    for (const lang of LANGUAGES) {
      const v = t.versions?.[lang];
      if (v && v.status === 'published' && humanApproved(v))
        docs.push({ type: 'technique', id: t.id, lang, version: t.version });
    }
  }
  for (const a of content.articles) {
    if (!ok(a)) continue;
    for (const lang of LANGUAGES) {
      const lr = a.review?.languages?.[lang];
      if (a.body[lang] && lr?.decision === 'approved' && humanApproved(lr))
        docs.push({ type: 'article', id: a.id, lang, version: a.version });
    }
  }
  return docs;
}
