#!/usr/bin/env node
// Genera docs/REVIEW_QUEUE.md: cola de revisión humana con las dudas (review_flags) de cada ficha y artículo.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadContent, PACKAGE_ROOT } from '../src/index.mjs';

const c = loadContent();
const lines = [
  '# Cola de revisión humana',
  '',
  'Generado por `node scripts/review-queue.mjs`. Todo está en `draft`; nada entra al corpus de Sensei hasta su aprobación.',
  '',
];
lines.push('## Artículos', '');
for (const a of c.articles) {
  lines.push(`### ${a.id} · ${a.title.es} (${a.status})`, '');
  for (const f of a.review_flags ?? []) lines.push(`- ${f}`);
  lines.push('');
}
lines.push('## Técnicas', '');
for (const t of c.techniques) {
  lines.push(`### ${t.id} · ${t.versions.es.title} (${t.family}, ${t.status})`, '');
  for (const f of t.review_flags ?? []) lines.push(`- ${f}`);
  lines.push('');
}
writeFileSync(join(PACKAGE_ROOT, 'docs', 'REVIEW_QUEUE.md'), lines.join('\n'));
console.log(`REVIEW_QUEUE.md: ${c.articles.length} artículos, ${c.techniques.length} técnicas`);
