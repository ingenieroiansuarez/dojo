/** E01-02 part 2 (D02-07) collaborative lineage: types, form parsing and the tree around a person. */

export const LINEAGE_RELATIONS = ['trained_under', 'promoted_by'] as const;
export type LineageRelation = (typeof LINEAGE_RELATIONS)[number];
export type LineageSide = 'teacher' | 'student';

export interface LineagePerson {
  identity_id: string;
  display_name: string | null;
}

export interface LineageSource {
  source_id: string;
  kind: 'link' | 'citation';
  url: string | null;
  citation: string | null;
  label: string | null;
  added_by_identity: string;
  created_at: string;
}

export interface LineageEdge {
  edge_id: string;
  discipline_code: string;
  relation: LineageRelation;
  teacher: LineagePerson;
  student: LineagePerson;
  started_on: string | null;
  ended_on: string | null;
  rank: { scheme_code: string; level_code: string } | null;
  promoted_on: string | null;
  status: 'pending' | 'confirmed' | 'rejected' | 'withdrawn';
  trust: 'unconfirmed' | 'confirmed' | 'sourced';
  proposed_by_identity: string;
  teacher_confirmed: boolean;
  student_confirmed: boolean;
  my_side: LineageSide | null;
  sources: LineageSource[];
  version: number;
  created_at: string;
  closed_at: string | null;
}

export interface LineageProfile {
  identity_id: string;
  display_name: string;
  visible: boolean;
  version: number;
  updated_at: string;
}

export interface MyLineage {
  identity_id: string;
  profile: LineageProfile | null;
  edges: LineageEdge[];
}

export interface LineageGraph {
  root: LineagePerson;
  discipline_code: string;
  edges: LineageEdge[];
}

export const MAX_SOURCES = 10;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^[a-z][a-z0-9_]{1,31}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const value = (form: FormData, name: string) => String(form.get(name) ?? '').trim();
const dateOf = (form: FormData, name: string) => {
  const v = value(form, name);
  return DATE.test(v) ? v : undefined;
};

/**
 * The body of a proposal, from the form (edge_id and identity are added by the action). Unknown
 * or malformed values are dropped and left for the API to reject.
 */
export function parseProposal(form: FormData): Record<string, unknown> {
  const counterpart = value(form, 'counterpart_identity_id');
  const side: LineageSide = value(form, 'my_side') === 'teacher' ? 'teacher' : 'student';
  const relation: LineageRelation =
    value(form, 'relation') === 'promoted_by' ? 'promoted_by' : 'trained_under';
  const body: Record<string, unknown> = {
    counterpart_identity_id: UUID.test(counterpart) ? counterpart : undefined,
    my_side: side,
    relation,
  };
  if (relation === 'promoted_by') {
    const [scheme, level] = value(form, 'rank').split('|');
    if (scheme && level && CODE.test(scheme) && CODE.test(level)) {
      body.scheme_code = scheme;
      body.level_code = level;
    }
    body.promoted_on = dateOf(form, 'promoted_on');
  } else {
    body.started_on = dateOf(form, 'started_on');
    body.ended_on = dateOf(form, 'ended_on');
  }
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
}

/** A source from the form: a link (https only) or a citation. */
export function parseSource(form: FormData): Record<string, unknown> {
  const label = value(form, 'label');
  if (value(form, 'kind') === 'citation')
    return { kind: 'citation', citation: value(form, 'citation'), ...(label ? { label } : {}) };
  return { kind: 'link', url: value(form, 'url'), ...(label ? { label } : {}) };
}

/** What the caller can do with one of their statements right now. */
export function actionsFor(e: LineageEdge): ('confirm' | 'reject' | 'withdraw')[] {
  if (!e.my_side) return [];
  if (e.status === 'confirmed') return ['withdraw'];
  if (e.status !== 'pending') return [];
  const mineConfirmed = e.my_side === 'teacher' ? e.teacher_confirmed : e.student_confirmed;
  return mineConfirmed ? ['withdraw'] : ['confirm', 'reject'];
}

export interface LineageLevel {
  depth: number;
  people: { person: LineagePerson; edges: LineageEdge[] }[];
}

/**
 * Confirmed statements around the root as levels of teachers (up) and students (down). Each
 * person appears once, at the nearest level; the API never returns a cycle, but a visited set
 * keeps this safe anyway.
 */
export function lineageLevels(
  rootId: string,
  edges: LineageEdge[],
): { up: LineageLevel[]; down: LineageLevel[] } {
  const confirmed = edges.filter((e) => e.status === 'confirmed');
  const walk = (dir: 'up' | 'down'): LineageLevel[] => {
    const levels: LineageLevel[] = [];
    const seen = new Set([rootId]);
    let frontier = [rootId];
    for (let depth = 1; frontier.length > 0 && depth <= 10; depth++) {
      const people = new Map<string, { person: LineagePerson; edges: LineageEdge[] }>();
      for (const e of confirmed) {
        const from = dir === 'up' ? e.student : e.teacher;
        const to = dir === 'up' ? e.teacher : e.student;
        if (!frontier.includes(from.identity_id) || seen.has(to.identity_id)) continue;
        const entry = people.get(to.identity_id) ?? { person: to, edges: [] };
        entry.edges.push(e);
        people.set(to.identity_id, entry);
      }
      if (people.size === 0) break;
      for (const id of people.keys()) seen.add(id);
      levels.push({
        depth,
        people: [...people.values()].sort((a, b) =>
          (a.person.display_name ?? '').localeCompare(b.person.display_name ?? ''),
        ),
      });
      frontier = [...people.keys()];
    }
    return levels;
  };
  return { up: walk('up'), down: walk('down') };
}
