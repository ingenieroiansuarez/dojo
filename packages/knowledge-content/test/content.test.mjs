import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadContent, validateContent, ragEligible } from '../src/index.mjs';

const content = loadContent();
const clone = () => structuredClone(content);
const errorsOf = (c) => validateContent(c);
const has = (errors, fragment) => errors.some((e) => e.includes(fragment));

test('el contenido real pasa todas las validaciones', () => {
  const errors = errorsOf(content);
  assert.deepEqual(errors, []);
});

test('alcance V1 (D08-15): 50-100 técnicas y 20-40 artículos, cubriendo todas las semillas', () => {
  assert.ok(content.techniques.length >= 50 && content.techniques.length <= 100);
  assert.ok(content.articles.length >= 20 && content.articles.length <= 40);
  const ids = new Set(content.techniques.map((t) => t.id));
  for (let i = 1; i <= 60; i++) assert.ok(ids.has(`T${String(i).padStart(3, '0')}`));
  const aids = new Set(content.articles.map((a) => a.id));
  for (let i = 1; i <= 25; i++) assert.ok(aids.has(`A${String(i).padStart(3, '0')}`));
});

test('todo el contenido nace como borrador IA fuera del corpus pedagógico', () => {
  for (const item of [...content.techniques, ...content.articles]) {
    assert.equal(item.status, 'draft', item.id);
    assert.equal(item.ai_draft, true, item.id);
    assert.equal(item.review.reviewer, null, item.id);
    assert.notEqual(item.visibility, 'public', item.id);
  }
  assert.equal(ragEligible(content).length, 0, 'sin revisión humana Sensei debe abstenerse');
});

test('cada fuente registrada se usa al menos una vez y es https', () => {
  const used = new Set();
  for (const t of content.techniques) {
    t.source_refs.forEach((r) => used.add(r.source_id));
    t.rules.forEach((r) => used.add(r.source_id));
  }
  for (const a of content.articles) a.source_refs.forEach((r) => used.add(r.source_id));
  for (const s of content.sources) {
    assert.ok(s.url.startsWith('https://'), s.id);
    assert.ok(used.has(s.id), `fuente sin uso: ${s.id}`);
  }
});

test('publicar sin revisor humano es rechazado', () => {
  const c = clone();
  c.techniques[0].status = 'published';
  c.techniques[0].visibility = 'public';
  assert.ok(has(errorsOf(c), 'publicado sin revisor humano'));
});

test('una IA no puede figurar como revisor', () => {
  const c = clone();
  Object.assign(c.techniques[0], { status: 'published', visibility: 'public' });
  c.techniques[0].review = {
    reviewer: 'Claude',
    reviewed_at: '2026-11-25',
    decision: 'approved',
    required: [],
  };
  assert.ok(has(errorsOf(c), 'IA no puede figurar como revisor'));
});

test('un borrador no puede ser público', () => {
  const c = clone();
  c.articles[0].visibility = 'public';
  assert.ok(has(errorsOf(c), 'solo contenido publicado puede ser public'));
});

test('citar una fuente no registrada es rechazado', () => {
  const c = clone();
  c.articles[0].body.es = c.articles[0].body.es.replace(
    '## Fuentes',
    'Dato inventado [src-inventada].\n\n## Fuentes',
  );
  assert.ok(has(errorsOf(c), 'fuente no registrada src-inventada'));
  const c2 = clone();
  c2.techniques[0].source_refs.push({
    source_id: 'src-no-existe',
    supports: 'x',
    evidence: 'documented',
  });
  assert.ok(has(errorsOf(c2), 'fuente desconocida src-no-existe'));
});

test('el grafo rechaza extremos inexistentes y ciclos de variantes', () => {
  const c = clone();
  c.edges.push({
    from: 'T001',
    to: 'T999',
    relation: 'related',
    context: 'x',
    source: 's',
    version: '0.1.0',
    status: 'draft',
  });
  assert.ok(has(errorsOf(c), 'extremo inexistente'));
  const c2 = clone();
  c2.edges.push({
    from: 'T050',
    to: 'T069',
    relation: 'variant_of',
    context: 'ciclo',
    source: 's',
    version: '0.1.0',
    status: 'draft',
  });
  assert.ok(has(errorsOf(c2), 'ciclo en relaciones variant_of'));
});

test('las aristas usan solo los tipos de la ontología y no todo es prerrequisito', () => {
  const rels = new Set(content.edges.map((e) => e.relation));
  for (const r of ['variant_of', 'prerequisite', 'transitions_to', 'counters', 'related'])
    assert.ok(rels.has(r), r);
  const prereq = content.edges.filter((e) => e.relation === 'prerequisite').length;
  assert.ok(prereq < content.edges.length / 2);
});

test('contenido revisado por un humano sí entra al corpus RAG', () => {
  const c = clone();
  const t = c.techniques[0];
  Object.assign(t, { status: 'published', visibility: 'demo_with_notice' });
  t.review = {
    reviewer: 'Instructor de prueba',
    reviewed_at: '2026-12-01',
    decision: 'approved',
    required: [],
  };
  t.versions.es.status = 'published';
  t.versions.es.reviewer = 'Instructor de prueba';
  t.versions.es.reviewed_at = '2026-12-01';
  assert.deepEqual(
    errorsOf(c).filter((e) => e.includes(t.id)),
    [],
  );
  const docs = ragEligible(c);
  assert.deepEqual(docs, [{ type: 'technique', id: t.id, lang: 'es', version: t.version }]);
});

test('las sumisiones llevan avisos de seguridad en los tres idiomas', () => {
  for (const t of content.techniques.filter((x) => x.family === 'submission')) {
    for (const lang of ['es', 'en', 'pt'])
      assert.ok(t.versions[lang].safety.length > 0, `${t.id} ${lang}`);
  }
});

test('las restricciones reglamentarias citan la fuente IBJJF correspondiente', () => {
  const footlock = content.techniques.find((t) => t.canonical_slug === 'straight-ankle-lock');
  assert.ok(footlock.rules.some((r) => r.source_id === 'src-ibjjf-rule-changes-2027'));
});

test('el catálogo amplio referencia fichas y posiciones existentes', () => {
  const entries = content.catalog.entries;
  assert.ok(entries.length >= 300, `catálogo con ${entries.length} entradas`);
  const fiches = new Set(entries.filter((e) => e.fiche).map((e) => e.fiche));
  assert.ok(fiches.size >= 80, 'el catálogo debe mapear las fichas completas');
});

test('cada idioma de un artículo necesita aprobación humana propia antes de entrar al RAG', () => {
  const c = clone();
  const a = c.articles[0];
  Object.assign(a, { status: 'published', visibility: 'demo_with_notice' });
  a.review = {
    reviewer: 'Editora de prueba',
    reviewed_at: '2026-12-01',
    decision: 'approved',
    required: [],
    languages: {
      es: { reviewer: 'Editora de prueba', reviewed_at: '2026-12-01', decision: 'approved' },
      en: { reviewer: 'Claude', reviewed_at: null, decision: 'rejected' },
      pt: { reviewer: 'Revisor PT', reviewed_at: '2026-12-02', decision: 'changes_requested' },
    },
  };
  const errors = errorsOf(c);
  assert.ok(has(errors, `artículo ${a.id} [en]: revisión de idioma sin revisor humano`));
  assert.ok(has(errors, `artículo ${a.id} [en]: revisión de idioma sin fecha`));
  assert.deepEqual(ragEligible(c), [{ type: 'article', id: a.id, lang: 'es', version: a.version }]);
});
