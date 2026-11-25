#!/usr/bin/env node
import { loadContent, validateContent, ragEligible } from '../src/index.mjs';

const content = loadContent();
const errors = validateContent(content);
const stats = {
  sources: content.sources.length,
  positions: content.positions.length,
  techniques: content.techniques.length,
  edges: content.edges.length,
  articles: content.articles.length,
  catalog_entries: content.catalog.entries.length,
  rag_eligible_documents: ragEligible(content).length,
};
console.log(JSON.stringify(stats, null, 2));
if (errors.length) {
  console.error(`\n${errors.length} errores:\n- ${errors.slice(0, 200).join('\n- ')}`);
  process.exit(1);
}
console.log('Contenido válido.');
