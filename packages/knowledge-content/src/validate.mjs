// Content validator: structural checks + editorial governance invariants from the handoff.
import { LANGUAGES } from './load.mjs';

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const STATUSES = new Set([
  'draft',
  'submitted',
  'expert_review',
  'editorial_review',
  'changes_requested',
  'published',
  'archived',
]);
const FAMILIES = new Set([
  'fundamental',
  'takedown',
  'guard',
  'guard_pass',
  'sweep',
  'pin',
  'escape',
  'submission',
  'transition',
]);
const KINDS = new Set(['technique', 'position', 'movement', 'concept']);
const RELATIONS = new Set(['variant_of', 'prerequisite', 'transitions_to', 'counters', 'related']);
const EVIDENCE = new Set([
  'documented',
  'oral_tradition',
  'rule',
  'scientific',
  'general_practice',
]);
const VISIBILITY = new Set(['editorial_only', 'demo_with_notice', 'public']);
const CATEGORIES = new Set([
  'history',
  'philosophy',
  'culture',
  'etiquette',
  'equipment',
  'rules',
  'sports_science',
  'methodology',
  'reference',
]);
const AI_REVIEWER = /(claude|gpt|openai|anthropic|llm|\bai\b|\bia\b|bot|assistant|asistente)/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;
const CITATION = /\[(src-[a-z0-9-]+)\]/g;
const DRAFT_NOTICE = { es: 'Borrador', en: 'draft', pt: 'Rascunho' };
const SOURCES_HEADING = { es: '## Fuentes', en: '## Sources', pt: '## Fontes' };

export const LIMITS = { techniques: [50, 100], articles: [20, 40], words: [200, 650] };

function governance(item, label, errors) {
  if (!STATUSES.has(item.status)) errors.push(`${label}: status inválido ${item.status}`);
  if (!VISIBILITY.has(item.visibility))
    errors.push(`${label}: visibility inválida ${item.visibility}`);
  if (typeof item.ai_draft !== 'boolean') errors.push(`${label}: ai_draft debe ser booleano`);
  if (!item.license) errors.push(`${label}: falta license`);
  const r = item.review;
  if (!r || !('reviewer' in r) || !Array.isArray(r.required)) {
    errors.push(`${label}: bloque review incompleto`);
    return;
  }
  if (item.status === 'published') {
    if (!r.reviewer || AI_REVIEWER.test(r.reviewer))
      errors.push(`${label}: publicado sin revisor humano identificado`);
    if (!r.reviewed_at || !ISO_DATE.test(r.reviewed_at))
      errors.push(`${label}: publicado sin fecha de revisión`);
    if (r.decision !== 'approved') errors.push(`${label}: publicado sin decisión "approved"`);
  } else {
    if (item.visibility === 'public')
      errors.push(`${label}: solo contenido publicado puede ser public`);
    if (r.decision === 'approved')
      errors.push(`${label}: decisión approved pero status ${item.status}`);
  }
  if (r.reviewer && AI_REVIEWER.test(r.reviewer))
    errors.push(`${label}: una IA no puede figurar como revisor`);
}

function sourceRefs(refs, sourceIds, label, errors) {
  if (!Array.isArray(refs) || refs.length === 0) return errors.push(`${label}: sin source_refs`);
  for (const ref of refs) {
    if (!sourceIds.has(ref.source_id)) errors.push(`${label}: fuente desconocida ${ref.source_id}`);
    if (!ref.supports) errors.push(`${label}: source_ref sin "supports"`);
    if (!EVIDENCE.has(ref.evidence)) errors.push(`${label}: evidence inválida ${ref.evidence}`);
  }
}

function hasCycle(nodes, edges) {
  const adj = new Map(nodes.map((n) => [n, []]));
  for (const e of edges) adj.get(e.from)?.push(e.to);
  const state = new Map();
  const visit = (n) => {
    if (state.get(n) === 1) return true;
    if (state.get(n) === 2) return false;
    state.set(n, 1);
    for (const m of adj.get(n) ?? []) if (visit(m)) return true;
    state.set(n, 2);
    return false;
  };
  return nodes.some((n) => visit(n));
}

export function validateContent(content, { limits = LIMITS } = {}) {
  const errors = [];
  const { sources, positions, edges, techniques, articles, catalog } = content;

  // Sources
  const sourceIds = new Set();
  for (const s of sources) {
    if (sourceIds.has(s.id)) errors.push(`fuente duplicada ${s.id}`);
    sourceIds.add(s.id);
    if (!/^src-[a-z0-9-]+$/.test(s.id)) errors.push(`id de fuente inválido ${s.id}`);
    if (!s.url?.startsWith('https://')) errors.push(`${s.id}: url debe ser https`);
    if (!s.title || !s.year || !s.verification?.method || !s.verification?.verified_at)
      errors.push(`${s.id}: metadatos o verificación incompletos`);
  }

  // Positions
  const positionIds = new Set(positions.map((p) => p.id));
  for (const p of positions)
    for (const l of LANGUAGES) if (!p.name?.[l]) errors.push(`${p.id}: falta nombre ${l}`);

  // Techniques
  const [tmin, tmax] = limits.techniques;
  if (techniques.length < tmin || techniques.length > tmax)
    errors.push(`se esperaban ${tmin}-${tmax} técnicas, hay ${techniques.length}`);
  const techIds = new Set();
  const slugs = new Set();
  for (const t of techniques) {
    const L = `técnica ${t.id}`;
    if (!/^T\d{3}$/.test(t.id)) errors.push(`${L}: id inválido`);
    if (techIds.has(t.id)) errors.push(`${L}: id duplicado`);
    techIds.add(t.id);
    if (!SLUG.test(t.canonical_slug ?? '') || slugs.has(t.canonical_slug))
      errors.push(`${L}: slug inválido o duplicado`);
    slugs.add(t.canonical_slug);
    if (t.discipline !== 'bjj') errors.push(`${L}: discipline`);
    if (!FAMILIES.has(t.family)) errors.push(`${L}: family ${t.family}`);
    if (!KINDS.has(t.kind)) errors.push(`${L}: kind ${t.kind}`);
    if (
      !Array.isArray(t.gi_modes) ||
      t.gi_modes.length === 0 ||
      t.gi_modes.some((g) => !['gi', 'nogi'].includes(g))
    )
      errors.push(`${L}: gi_modes`);
    if (!Number.isInteger(t.difficulty) || t.difficulty < 1 || t.difficulty > 5)
      errors.push(`${L}: difficulty`);
    for (const k of ['initial_position', 'final_position']) {
      const p = t[k];
      if (p && (!positionIds.has(p.position) || !['top', 'bottom', 'neutral'].includes(p.role)))
        errors.push(`${L}: ${k} inválida`);
    }
    if (t.position_ref && !positionIds.has(t.position_ref))
      errors.push(`${L}: position_ref inexistente`);
    if (t.kind === 'position' && !t.position_ref)
      errors.push(`${L}: una técnica-posición necesita position_ref`);
    for (const r of t.rules ?? [])
      if (!sourceIds.has(r.source_id)) errors.push(`${L}: regla sin fuente registrada`);
    sourceRefs(t.source_refs, sourceIds, L, errors);
    governance(t, L, errors);
    const v = t.versions;
    if (!v || typeof v !== 'object') {
      errors.push(`${L}: falta versions`);
      continue;
    }
    for (const lang of LANGUAGES) {
      const lv = v[lang];
      const LL = `${L} [${lang}]`;
      if (!lv) {
        errors.push(`${LL}: falta versión`);
        continue;
      }
      if (!lv.title || lv.title.length < 2) errors.push(`${LL}: título`);
      if (!lv.description || lv.description.length < 40)
        errors.push(`${LL}: descripción demasiado corta`);
      if (!Array.isArray(lv.key_points) || lv.key_points.length < 2)
        errors.push(`${LL}: key_points`);
      if (!Array.isArray(lv.common_errors) || lv.common_errors.length < 1)
        errors.push(`${LL}: common_errors`);
      if (!Array.isArray(lv.safety) || !Array.isArray(lv.aliases))
        errors.push(`${LL}: safety/aliases deben ser listas`);
      if (t.family === 'submission' && (!lv.safety || lv.safety.length === 0))
        errors.push(`${LL}: una sumisión necesita avisos de seguridad`);
      if (!STATUSES.has(lv.status)) errors.push(`${LL}: status`);
      if (
        lv.status === 'published' &&
        (!lv.reviewer || AI_REVIEWER.test(lv.reviewer) || !ISO_DATE.test(lv.reviewed_at ?? ''))
      )
        errors.push(`${LL}: traducción publicada sin revisor humano o sin fecha`);
      if (lv.status === 'published' && t.status !== 'published')
        errors.push(`${LL}: traducción publicada en una técnica ${t.status}`);
      if (lang !== 'es' && lv.translation_of !== 'es')
        errors.push(`${LL}: translation_of debe ser "es"`);
    }
    if (t.seed_title_es && v.es && v.es.title !== t.seed_title_es)
      errors.push(`${L}: el título ES debe coincidir con el seed (${t.seed_title_es})`);
  }
  for (let i = 1; i <= 60; i++) {
    const id = `T${String(i).padStart(3, '0')}`;
    if (!techIds.has(id)) errors.push(`falta la técnica semilla ${id}`);
  }

  // Edges
  const edgeKeys = new Set();
  const degree = new Map([...techIds].map((id) => [id, 0]));
  for (const e of edges) {
    const L = `arista ${e.from}->${e.to}`;
    if (!techIds.has(e.from) || !techIds.has(e.to)) errors.push(`${L}: extremo inexistente`);
    if (e.from === e.to) errors.push(`${L}: lazo`);
    if (!RELATIONS.has(e.relation)) errors.push(`${L}: relación ${e.relation}`);
    if (!e.context || !e.source || !e.version) errors.push(`${L}: faltan context/source/version`);
    if (e.source_id && !sourceIds.has(e.source_id)) errors.push(`${L}: source_id desconocido`);
    const key = `${e.from}|${e.to}|${e.relation}`;
    if (edgeKeys.has(key)) errors.push(`${L}: duplicada`);
    edgeKeys.add(key);
    degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
    degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
  }
  for (const [id, d] of degree) if (d === 0) errors.push(`técnica ${id} aislada en el grafo`);
  for (const rel of ['variant_of', 'prerequisite']) {
    if (
      hasCycle(
        [...techIds],
        edges.filter((e) => e.relation === rel),
      )
    )
      errors.push(`ciclo en relaciones ${rel}`);
  }

  // Articles
  const [amin, amax] = limits.articles;
  if (articles.length < amin || articles.length > amax)
    errors.push(`se esperaban ${amin}-${amax} artículos, hay ${articles.length}`);
  const articleIds = new Set();
  for (const a of articles) {
    const L = `artículo ${a.id}`;
    if (!/^A\d{3}$/.test(a.id) || articleIds.has(a.id))
      errors.push(`${L}: id inválido o duplicado`);
    articleIds.add(a.id);
    if (a._dir && a._dir !== `${a.id}-${a.slug}`)
      errors.push(`${L}: la carpeta debe llamarse ${a.id}-${a.slug}`);
    if (!SLUG.test(a.slug ?? '')) errors.push(`${L}: slug`);
    if (!CATEGORIES.has(a.category)) errors.push(`${L}: category ${a.category}`);
    for (const lang of LANGUAGES) {
      if (!a.title?.[lang] || !a.summary?.[lang]) errors.push(`${L}: título/resumen ${lang}`);
    }
    for (const tid of a.related_techniques ?? [])
      if (!techIds.has(tid)) errors.push(`${L}: técnica relacionada inexistente ${tid}`);
    sourceRefs(a.source_refs, sourceIds, L, errors);
    governance(a, L, errors);
    for (const [lang, lr] of Object.entries(a.review?.languages ?? {})) {
      const LL = `${L} [${lang}]`;
      if (!LANGUAGES.includes(lang)) errors.push(`${LL}: idioma de revisión desconocido`);
      if (!lr.reviewer || AI_REVIEWER.test(lr.reviewer))
        errors.push(`${LL}: revisión de idioma sin revisor humano`);
      if (!lr.reviewed_at || !ISO_DATE.test(lr.reviewed_at))
        errors.push(`${LL}: revisión de idioma sin fecha`);
      if (!['approved', 'changes_requested', 'rejected'].includes(lr.decision))
        errors.push(`${LL}: revisión de idioma sin decisión válida`);
      if (lr.decision === 'approved' && a.status !== 'published')
        errors.push(`${LL}: idioma aprobado pero artículo en ${a.status}`);
    }
    const metaIds = new Set((a.source_refs ?? []).map((r) => r.source_id));
    for (const lang of LANGUAGES) {
      const md = a.body?.[lang];
      const LL = `${L} [${lang}]`;
      if (!md) {
        errors.push(`${LL}: falta el cuerpo`);
        continue;
      }
      if (!md.startsWith('# ')) errors.push(`${LL}: debe empezar con "# título"`);
      if (
        a.status !== 'published' &&
        !md.slice(0, 600).toLowerCase().includes(DRAFT_NOTICE[lang].toLowerCase())
      )
        errors.push(`${LL}: falta aviso de borrador`);
      if (!md.includes(SOURCES_HEADING[lang]))
        errors.push(`${LL}: falta sección ${SOURCES_HEADING[lang]}`);
      const cited = [...md.matchAll(CITATION)].map((m) => m[1]);
      if (cited.length === 0) errors.push(`${LL}: sin citas en el cuerpo`);
      for (const c of cited) {
        if (!sourceIds.has(c)) errors.push(`${LL}: cita a fuente no registrada ${c}`);
        else if (!metaIds.has(c))
          errors.push(`${LL}: ${c} citado pero ausente de meta.source_refs`);
      }
      if (a.category !== 'reference') {
        const words = md
          .split(SOURCES_HEADING[lang])[0]
          .replace(CITATION, '')
          .split(/\s+/)
          .filter(Boolean).length;
        if (words < limits.words[0] || words > limits.words[1])
          errors.push(`${LL}: ${words} palabras fuera de ${limits.words.join('-')}`);
      }
    }
  }

  // Catalog (candidate taxonomy towards >1000, D04-02)
  if (catalog?.entries?.length) {
    const catPositions = new Set([
      ...positionIds,
      ...(catalog.positions_extra ?? []).map((p) => p.id),
    ]);
    const catIds = new Set();
    const catSlugs = new Set();
    for (const c of catalog.entries) {
      if (!/^C\d{4}$/.test(c.id) || catIds.has(c.id))
        errors.push(`catálogo ${c.id}: id inválido o duplicado`);
      catIds.add(c.id);
      if (!SLUG.test(c.slug ?? '') || catSlugs.has(c.slug))
        errors.push(`catálogo ${c.id}: slug inválido o duplicado`);
      catSlugs.add(c.slug);
    }
    for (const c of catalog.entries) {
      const L = `catálogo ${c.id}`;
      for (const lang of LANGUAGES) if (!c.name?.[lang]) errors.push(`${L}: falta nombre ${lang}`);
      if (!FAMILIES.has(c.family)) errors.push(`${L}: family ${c.family}`);
      if (c.status !== 'candidate' || c.ai_draft !== true)
        errors.push(`${L}: debe ser candidate y ai_draft`);
      for (const k of ['initial_position', 'final_position'])
        if (c[k] && !catPositions.has(c[k].position))
          errors.push(`${L}: ${k} inexistente ${c[k].position}`);
      if (c.variant_of && !techIds.has(c.variant_of) && !catIds.has(c.variant_of))
        errors.push(`${L}: variant_of inexistente ${c.variant_of}`);
      if (c.fiche && !techIds.has(c.fiche)) errors.push(`${L}: fiche inexistente ${c.fiche}`);
    }
  }

  return errors;
}
