/** Shapes of /v1/rubrics and /v1/evaluations (07_API_CONTRACTS/openapi.json). */
export const DIMENSIONS = ['execution', 'comprehension', 'application'] as const;
export const RECOMMENDATIONS = ['ready', 'not_yet', 'needs_work'] as const;
export const EVALUATORS = ['owner', 'instructor', 'master_issuer'];
export const DECIDERS = ['owner', 'master_issuer'];

export interface Rubric {
  rubric_id: string;
  academy_id: string;
  academy_name: string;
  title: string;
  description: string | null;
  scale_max: number;
  status: 'draft' | 'published' | 'archived';
  based_on: string | null;
  is_synthetic: boolean;
  version: number;
  published_at: string | null;
  criterion_count: number;
}

export interface RubricCriterion {
  criterion_id: string;
  position: number;
  dimension: (typeof DIMENSIONS)[number];
  title: string;
  description: string | null;
  technique_refs: string[];
}

export type RubricDetail = Rubric & { criteria: RubricCriterion[] };

export interface EvaluationScore {
  criterion_id: string;
  position: number;
  dimension: string;
  title: string;
  score: number;
}

export interface Evaluation {
  evaluation_id: string;
  academy_id: string;
  academy_name: string;
  rubric_id: string;
  rubric_title: string;
  rubric_version: number;
  scale_max: number;
  affiliation_id: string;
  identity_id: string;
  display_name: string;
  kind: 'official' | 'self';
  status: 'submitted' | 'approved' | 'returned' | 'self_recorded';
  by_me: boolean;
  comment: string | null;
  evidence: string | null;
  shared_with_academy: boolean;
  decided_at: string | null;
  decision_note: string | null;
  version: number;
  created_at: string;
  scores: EvaluationScore[];
}

export interface EvaluationPrivate {
  recommendation: (typeof RECOMMENDATIONS)[number] | null;
  indicators: string | null;
  updated_at: string;
}

export type StaffEvaluation = Evaluation & { private: EvaluationPrivate | null };

/** Scores posted by a form with one `score_<criterion_id>` field per criterion. */
export const formScores = (form: FormData, criterionIds: string[]) =>
  criterionIds.map((id) => ({ criterion_id: id, score: Number(form.get(`score_${id}`)) }));
