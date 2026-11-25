/** Shapes of /v1/curricula (07_API_CONTRACTS/openapi.json: Curriculum, CurriculumUnit). */
export interface CurriculumSummary {
  curriculum_id: string;
  scope: 'universal' | 'academy';
  academy_id: string | null;
  academy_name: string | null;
  title: string;
  description: string | null;
  status: 'draft' | 'published' | 'archived';
  based_on: string | null;
  is_synthetic: boolean;
  version: number;
  published_at: string | null;
  unit_count: number;
}

export interface CurriculumUnit {
  unit_id: string;
  position: number;
  title: string;
  objectives: string | null;
  technique_refs: string[];
}

export type CurriculumDetail = CurriculumSummary & { units: CurriculumUnit[] };

export const STAFF = ['owner', 'instructor', 'reception'];
export const PLANNERS = ['owner', 'instructor'];

/** Academies a planner can create curricula in, from the branches the API lists. */
export const academyOptions = (
  tenantId: string,
  branches: { academy_id: string; academy_name: string }[],
) =>
  [...new Map(branches.map((b) => [b.academy_id, b.academy_name])).entries()].map(
    ([academyId, name]) => ({ value: `${tenantId}|${academyId}`, label: name }),
  );
