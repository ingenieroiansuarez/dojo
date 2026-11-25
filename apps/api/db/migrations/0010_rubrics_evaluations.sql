-- E02-02 (part 1): rubrics, evaluations, self-assessment and the master's private indicators.
-- D03-17 (rúbricas configurables de ejecución, comprensión y aplicación), D03-04 (evaluaciones
-- formales, indicadores y aprobación del maestro), D03-03 (autoevaluación y validación oficial
-- diferenciadas), D03-18 (indicadores de graduación privados del maestro), US06 (rúbrica
-- versionada, evidencia y comentario; recomendación solo visible al maestro).
--
-- How it works:
-- - A rubric is a list of criteria, each in one dimension (execution, comprehension or
--   application), scored 1..scale_max. Like curricula, it is edited as a draft and frozen when
--   published; a new version is a copy (based_on). Evaluations always point at a frozen rubric.
-- - An official evaluation is written by an instructor or owner for an approved student of the
--   academy, with one score per criterion, a comment and evidence. It stays `submitted` until a
--   master (owner or master_issuer, never its own evaluator) approves or returns it. The student
--   sees it only once approved.
-- - A self-assessment is written by the student (or a minor's verified guardian) outside any
--   tenant context. It is `self_recorded`, never approvable, private unless the student shares it.
-- - The recommendation and graduation indicators live in evaluation_private, readable only by
--   owner, instructor and master_issuer of the tenant, enforced here and not only by the API.
-- Evaluations never promote anyone: promotion is a separate, signed act (US02, E01-03).

CREATE TABLE rubric (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  academy_id uuid NOT NULL,
  discipline_code text NOT NULL DEFAULT 'bjj' REFERENCES discipline(code),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description text CHECK (length(description) <= 1000),
  scale_max int NOT NULL DEFAULT 5 CHECK (scale_max BETWEEN 2 AND 10),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  based_on uuid REFERENCES rubric(id),
  is_synthetic boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL REFERENCES account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  version int NOT NULL DEFAULT 1,
  CHECK ((status = 'draft') = (published_at IS NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, academy_id, id),
  FOREIGN KEY (tenant_id, academy_id) REFERENCES academy (tenant_id, id)
);

CREATE TABLE rubric_criterion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  rubric_id uuid NOT NULL,
  position int NOT NULL CHECK (position BETWEEN 1 AND 50),
  dimension text NOT NULL CHECK (dimension IN ('execution', 'comprehension', 'application')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description text CHECK (length(description) <= 500),
  technique_refs text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(technique_refs) <= 10
           AND array_to_string(technique_refs, ',') ~ '^(T[0-9]{3,4}(,T[0-9]{3,4})*)?$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rubric_id, position),
  UNIQUE (rubric_id, id),
  FOREIGN KEY (tenant_id, rubric_id) REFERENCES rubric (tenant_id, id)
);

-- Criteria change only while their rubric is a draft.
CREATE FUNCTION app.rubric_criterion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM rubric
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.rubric_id ELSE NEW.rubric_id END;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'rubric not found' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF st <> 'draft' THEN
    RAISE EXCEPTION 'rubric is not a draft' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.rubric_id <> OLD.rubric_id THEN
    RAISE EXCEPTION 'criterion rubric is immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER rubric_criterion_guard BEFORE INSERT OR UPDATE OR DELETE ON rubric_criterion
  FOR EACH ROW EXECUTE FUNCTION app.rubric_criterion_guard();

CREATE FUNCTION app.rubric_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.academy_id <> OLD.academy_id
     OR NEW.based_on IS DISTINCT FROM OLD.based_on OR NEW.created_by <> OLD.created_by
     OR NEW.is_synthetic <> OLD.is_synthetic OR NEW.discipline_code <> OLD.discipline_code THEN
    RAISE EXCEPTION 'rubric ownership is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'draft' AND (NEW.title <> OLD.title OR NEW.scale_max <> OLD.scale_max
                                OR NEW.description IS DISTINCT FROM OLD.description) THEN
    RAISE EXCEPTION 'a published rubric is not edited; copy it into a new draft'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT ((OLD.status = 'draft' AND NEW.status = 'published')
            OR (OLD.status = 'published' AND NEW.status = 'archived')) THEN
      RAISE EXCEPTION 'rubric transition % -> % not allowed', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'published'
       AND NOT EXISTS (SELECT 1 FROM rubric_criterion c WHERE c.rubric_id = NEW.id) THEN
      RAISE EXCEPTION 'a rubric needs at least one criterion to be published'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER rubric_transition BEFORE UPDATE ON rubric
  FOR EACH ROW EXECUTE FUNCTION app.rubric_transition();

CREATE TABLE evaluation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  academy_id uuid NOT NULL,
  rubric_id uuid NOT NULL,
  affiliation_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('official', 'self')),
  status text NOT NULL CHECK (status IN ('submitted', 'approved', 'returned', 'self_recorded')),
  author_account_id uuid NOT NULL REFERENCES account(id),
  comment text CHECK (length(comment) <= 2000),
  evidence text CHECK (length(evidence) <= 2000),
  -- Self-assessments are private to the student unless shared with the academy.
  shared_with_academy boolean NOT NULL DEFAULT false,
  decided_by uuid REFERENCES account(id),
  decided_at timestamptz,
  decision_note text CHECK (length(decision_note) <= 1000),
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'self') = (status = 'self_recorded')),
  CHECK (kind = 'self' OR NOT shared_with_academy),
  CHECK ((status IN ('approved', 'returned')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (decided_by IS DISTINCT FROM author_account_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, academy_id, rubric_id) REFERENCES rubric (tenant_id, academy_id, id),
  FOREIGN KEY (tenant_id, affiliation_id) REFERENCES affiliation (tenant_id, id)
);
CREATE INDEX evaluation_affiliation ON evaluation (tenant_id, affiliation_id, created_at);

CREATE TABLE evaluation_score (
  evaluation_id uuid NOT NULL REFERENCES evaluation(id),
  rubric_id uuid NOT NULL,
  criterion_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  score int NOT NULL CHECK (score BETWEEN 1 AND 10),
  PRIMARY KEY (evaluation_id, criterion_id),
  FOREIGN KEY (rubric_id, criterion_id) REFERENCES rubric_criterion (rubric_id, id)
);

-- Graduation indicators of the master (D03-18): never visible to the student or a guardian.
CREATE TABLE evaluation_private (
  evaluation_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  recommendation text CHECK (recommendation IN ('ready', 'not_yet', 'needs_work')),
  indicators text CHECK (length(indicators) <= 2000),
  updated_by uuid NOT NULL REFERENCES account(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, evaluation_id) REFERENCES evaluation (tenant_id, id)
);

-- Shape of a new evaluation: published rubric of the same academy, approved affiliation of that
-- academy, written by the caller, first version, undecided.
CREATE FUNCTION app.evaluation_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM rubric r WHERE r.id = NEW.rubric_id AND r.status = 'published') THEN
    RAISE EXCEPTION 'evaluations use a published rubric' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status NOT IN ('submitted', 'self_recorded') OR NEW.version <> 1
     OR NEW.decided_by IS NOT NULL OR NEW.author_account_id <> app.current_account() THEN
    RAISE EXCEPTION 'invalid new evaluation' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER evaluation_insert_guard BEFORE INSERT ON evaluation
  FOR EACH ROW EXECUTE FUNCTION app.evaluation_insert_guard();

-- submitted -> approved | returned, once; content fixed after insert except sharing a self-assessment.
CREATE FUNCTION app.evaluation_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.academy_id <> OLD.academy_id
     OR NEW.rubric_id <> OLD.rubric_id OR NEW.affiliation_id <> OLD.affiliation_id
     OR NEW.kind <> OLD.kind OR NEW.author_account_id <> OLD.author_account_id
     OR NEW.comment IS DISTINCT FROM OLD.comment OR NEW.evidence IS DISTINCT FROM OLD.evidence
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'evaluation content is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT (OLD.status = 'submitted' AND NEW.status IN ('approved', 'returned')) THEN
      RAISE EXCEPTION 'evaluation transition % -> % not allowed', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.decided_by IS DISTINCT FROM app.current_account() THEN
      RAISE EXCEPTION 'the decision is recorded by its author' USING ERRCODE = 'check_violation';
    END IF;
    -- Only a master decides: owner or master_issuer of the tenant, never the evaluator (CHECK).
    IF NOT app.has_tenant_role(ARRAY['owner', 'master_issuer']) THEN
      RAISE EXCEPTION 'only a master approves or returns an evaluation'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
        OR NEW.decision_note IS DISTINCT FROM OLD.decision_note THEN
    RAISE EXCEPTION 'decision fields change only with the decision' USING ERRCODE = 'check_violation';
  END IF;
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER evaluation_transition BEFORE UPDATE ON evaluation
  FOR EACH ROW EXECUTE FUNCTION app.evaluation_transition();

-- Scores belong to the evaluation's rubric, within its scale, and are written with the evaluation
-- (in the same transaction, while it is still undecided).
CREATE FUNCTION app.evaluation_score_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ev record;
BEGIN
  SELECT e.tenant_id, e.rubric_id, e.status, e.author_account_id, r.scale_max INTO ev
    FROM evaluation e JOIN rubric r ON r.id = e.rubric_id WHERE e.id = NEW.evaluation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'evaluation not found' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF ev.status NOT IN ('submitted', 'self_recorded') OR ev.author_account_id <> app.current_account()
     OR NEW.rubric_id <> ev.rubric_id OR NEW.tenant_id <> ev.tenant_id
     OR NEW.score > ev.scale_max THEN
    RAISE EXCEPTION 'invalid score' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER evaluation_score_guard BEFORE INSERT ON evaluation_score
  FOR EACH ROW EXECUTE FUNCTION app.evaluation_score_guard();
CREATE TRIGGER evaluation_score_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON evaluation_score
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_mutation();

-- Role of the caller in the active tenant. Reads role_assignment under its own RLS (own rows).
CREATE FUNCTION app.has_tenant_role(wanted text[]) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM role_assignment ra
                  WHERE ra.account_id = app.current_account()
                    AND ra.tenant_id = app.current_tenant()
                    AND ra.role = ANY (wanted))
$$;

-- RLS ----------------------------------------------------------------------------------------
ALTER TABLE rubric ENABLE ROW LEVEL SECURITY;             ALTER TABLE rubric FORCE ROW LEVEL SECURITY;
ALTER TABLE rubric_criterion ENABLE ROW LEVEL SECURITY;   ALTER TABLE rubric_criterion FORCE ROW LEVEL SECURITY;
ALTER TABLE evaluation ENABLE ROW LEVEL SECURITY;         ALTER TABLE evaluation FORCE ROW LEVEL SECURITY;
ALTER TABLE evaluation_score ENABLE ROW LEVEL SECURITY;   ALTER TABLE evaluation_score FORCE ROW LEVEL SECURITY;
ALTER TABLE evaluation_private ENABLE ROW LEVEL SECURITY; ALTER TABLE evaluation_private FORCE ROW LEVEL SECURITY;

-- Staff work inside their tenant (roles checked by the API).
CREATE POLICY tenant_scope ON rubric TO mas_runtime
  USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());
CREATE POLICY tenant_scope ON rubric_criterion TO mas_runtime
  USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());
-- Students read the published rubrics of academies where they (or a guarded minor) are approved,
-- to assess themselves and to read their evaluations.
CREATE POLICY rubric_member_read ON rubric FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND status <> 'draft'
         AND academy_id IN (SELECT af.academy_id FROM affiliation af WHERE af.status = 'approved'));
CREATE POLICY criterion_member_read ON rubric_criterion FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND rubric_id IN (SELECT r.id FROM rubric r));

-- Evaluations inside the tenant: official ones, and self-assessments the student shared.
CREATE POLICY evaluation_staff ON evaluation TO mas_runtime
  USING (tenant_id = app.current_tenant() AND (kind = 'official' OR shared_with_academy))
  WITH CHECK (tenant_id = app.current_tenant() AND kind = 'official');
-- Subject side: own evaluations (or a guarded minor's), official ones once approved.
CREATE POLICY evaluation_subject_read ON evaluation FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL
         AND affiliation_id IN (SELECT af.id FROM affiliation af WHERE app.may_act_for(af.identity_id))
         AND (kind = 'self' OR status = 'approved'));
CREATE POLICY evaluation_self_write ON evaluation FOR INSERT TO mas_runtime
  WITH CHECK (app.current_tenant() IS NULL AND kind = 'self'
              AND affiliation_id IN (SELECT af.id FROM affiliation af
                                      WHERE af.status = 'approved' AND app.may_act_for(af.identity_id)));
CREATE POLICY evaluation_self_share ON evaluation FOR UPDATE TO mas_runtime
  USING (app.current_tenant() IS NULL AND kind = 'self'
         AND affiliation_id IN (SELECT af.id FROM affiliation af WHERE app.may_act_for(af.identity_id)))
  WITH CHECK (app.current_tenant() IS NULL AND kind = 'self');
-- Official evaluations are only for approved affiliations of the rubric's academy.
CREATE POLICY evaluation_affiliation_shape ON evaluation AS RESTRICTIVE FOR INSERT TO mas_runtime
  WITH CHECK (EXISTS (SELECT 1 FROM affiliation af
                       WHERE af.id = evaluation.affiliation_id AND af.tenant_id = evaluation.tenant_id
                         AND af.academy_id = evaluation.academy_id AND af.status = 'approved'));
-- Minors: no evaluation is read or written without live guardian consent for the tenant.
CREATE POLICY evaluation_minor_consent ON evaluation AS RESTRICTIVE TO mas_runtime
  USING (EXISTS (SELECT 1 FROM affiliation af
                  WHERE af.id = evaluation.affiliation_id
                    AND (NOT af.subject_is_minor
                         OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation'))))
  WITH CHECK (EXISTS (SELECT 1 FROM affiliation af
                       WHERE af.id = evaluation.affiliation_id
                         AND (NOT af.subject_is_minor
                              OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation'))));

-- Scores are visible wherever their evaluation is, and written by the evaluation's author.
CREATE POLICY score_read ON evaluation_score FOR SELECT TO mas_runtime
  USING (evaluation_id IN (SELECT e.id FROM evaluation e));
CREATE POLICY score_write ON evaluation_score FOR INSERT TO mas_runtime
  WITH CHECK (evaluation_id IN (SELECT e.id FROM evaluation e));

-- Private indicators: owner, instructor and master_issuer of the tenant only.
CREATE POLICY private_masters ON evaluation_private TO mas_runtime
  USING (tenant_id = app.current_tenant()
         AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer'])
         AND evaluation_id IN (SELECT e.id FROM evaluation e))
  WITH CHECK (tenant_id = app.current_tenant() AND updated_by = app.current_account()
              AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer'])
              AND evaluation_id IN (SELECT e.id FROM evaluation e WHERE e.kind = 'official'));

-- Audit of a self-assessment, written outside the tenant context for the affiliation's tenant.
CREATE POLICY audit_self_assessment ON audit_log FOR INSERT TO mas_runtime
  WITH CHECK (actor_account_id = app.current_account() AND app.current_tenant() IS NULL
              AND resource_type = 'evaluation' AND action LIKE 'self_assessment.%'
              AND tenant_id IN (SELECT e.tenant_id FROM evaluation e
                                 WHERE e.id = audit_log.resource_id AND e.kind = 'self'));

GRANT SELECT, INSERT ON rubric, evaluation TO mas_runtime;
GRANT UPDATE (title, description, scale_max, status, published_at, version) ON rubric TO mas_runtime;
GRANT SELECT, INSERT, DELETE ON rubric_criterion TO mas_runtime;
GRANT UPDATE (status, decided_by, decided_at, decision_note, shared_with_academy, version)
  ON evaluation TO mas_runtime;
GRANT SELECT, INSERT ON evaluation_score TO mas_runtime;
GRANT SELECT, INSERT ON evaluation_private TO mas_runtime;
GRANT UPDATE (recommendation, indicators, updated_by, updated_at) ON evaluation_private TO mas_runtime;
