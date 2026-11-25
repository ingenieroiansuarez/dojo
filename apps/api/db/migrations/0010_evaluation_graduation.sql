-- E02-02: rubrics, evaluations, private graduation indicators, goals and graduations.
-- D03-03 (autoevaluación y validación oficial diferenciadas), D03-04 (evaluaciones formales,
-- indicadores y aprobación del maestro), D03-08 (objetivos personales y del maestro), D03-17
-- (rúbricas de ejecución, comprensión y aplicación), D03-18 (indicadores de graduación privados del
-- maestro), D01-06 (graduaciones por maestros autorizados), US06 (rúbrica versionada, evidencia y
-- comentario; recomendación solo visible al maestro), US02 (ascenso con autoridad y evaluación).
--
-- How it works:
-- * A rubric is a fixed list of criteria, each scored on a small scale and tagged with one
--   dimension (execution, comprehension, application). It is published as it is created and never
--   edited; a new version is a new rubric (based_on) and the old one is archived.
-- * An evaluation scores every criterion of one rubric for one student. 'official' evaluations are
--   recorded by teaching staff inside the tenant; 'self' assessments are written by the adult
--   student outside any tenant context and stay private unless the student shares them. Both are
--   append-only and always labelled, so a self-assessment can never pass for an official one.
-- * Each official evaluation carries a private part (recommendation and note) in its own table,
--   readable only by the tenant's teaching staff: never by the student, a guardian or reception.
-- * A graduation (promotion) is proposed by teaching staff on an official evaluation and decided
--   by a master issuer. Nothing promotes automatically: there is no path from attendance, XP, AI or
--   indicators to an approved promotion other than a master's explicit decision. Approved
--   promotions are immutable; revoking one is E01-05 (two approvers). Turning it into a signed
--   credential is E01-03.

-- Teaching roles of the active tenant, from server-side assignments. Policies use it so private
-- data stays hidden even from other staff of the same tenant (reception, finance...).
CREATE FUNCTION app.has_tenant_role(wanted text[]) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM role_assignment ra
                  WHERE ra.tenant_id = app.current_tenant() AND ra.account_id = app.current_account()
                    AND ra.role = ANY (wanted))
$$;
GRANT EXECUTE ON FUNCTION app.has_tenant_role(text[]) TO mas_runtime;

-- Rank schemes (global catalog, domain.md RankScheme versioned by discipline and age) -------------
CREATE TABLE rank_scheme (
  code text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,31}$'),
  discipline_code text NOT NULL REFERENCES discipline(code),
  audience text NOT NULL CHECK (audience IN ('adult', 'youth')),
  version int NOT NULL DEFAULT 1,
  active boolean NOT NULL DEFAULT true
);
CREATE TABLE rank_level (
  scheme_code text NOT NULL REFERENCES rank_scheme(code),
  code text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,31}$'),
  position int NOT NULL CHECK (position BETWEEN 1 AND 50),
  max_stripes int NOT NULL CHECK (max_stripes BETWEEN 0 AND 10),
  PRIMARY KEY (scheme_code, code),
  UNIQUE (scheme_code, position)
);
-- BJJ belt order (IBJJF general system, structure only; names are translated by the clients).
INSERT INTO rank_scheme (code, discipline_code, audience) VALUES
  ('bjj_adult', 'bjj', 'adult'), ('bjj_youth', 'bjj', 'youth') ON CONFLICT (code) DO NOTHING;
INSERT INTO rank_level (scheme_code, code, position, max_stripes) VALUES
  ('bjj_adult', 'white', 1, 4), ('bjj_adult', 'blue', 2, 4), ('bjj_adult', 'purple', 3, 4),
  ('bjj_adult', 'brown', 4, 4), ('bjj_adult', 'black', 5, 6),
  ('bjj_youth', 'white', 1, 4), ('bjj_youth', 'grey_white', 2, 4), ('bjj_youth', 'grey', 3, 4),
  ('bjj_youth', 'grey_black', 4, 4), ('bjj_youth', 'yellow_white', 5, 4), ('bjj_youth', 'yellow', 6, 4),
  ('bjj_youth', 'yellow_black', 7, 4), ('bjj_youth', 'orange_white', 8, 4), ('bjj_youth', 'orange', 9, 4),
  ('bjj_youth', 'orange_black', 10, 4), ('bjj_youth', 'green_white', 11, 4), ('bjj_youth', 'green', 12, 4),
  ('bjj_youth', 'green_black', 13, 4)
ON CONFLICT DO NOTHING;

-- Rubrics -------------------------------------------------------------------------------------
CREATE TABLE rubric (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  academy_id uuid NOT NULL,
  discipline_code text NOT NULL DEFAULT 'bjj' REFERENCES discipline(code),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description text CHECK (length(description) <= 1000),
  status text NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'archived')),
  based_on uuid,
  created_by uuid NOT NULL REFERENCES account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, academy_id) REFERENCES academy (tenant_id, id),
  FOREIGN KEY (tenant_id, based_on) REFERENCES rubric (tenant_id, id)
);
CREATE INDEX rubric_tenant ON rubric (tenant_id, status);

CREATE TABLE rubric_criterion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  rubric_id uuid NOT NULL,
  position int NOT NULL CHECK (position BETWEEN 1 AND 30),
  dimension text NOT NULL CHECK (dimension IN ('execution', 'comprehension', 'application')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description text CHECK (length(description) <= 500),
  scale_max int NOT NULL DEFAULT 5 CHECK (scale_max BETWEEN 2 AND 10),
  UNIQUE (rubric_id, position),
  UNIQUE (tenant_id, id),
  UNIQUE (rubric_id, id),
  FOREIGN KEY (tenant_id, rubric_id) REFERENCES rubric (tenant_id, id)
);

-- Criteria are written together with their rubric (same transaction) and never changed: once a
-- rubric has been read by anybody it is the version evaluations point at.
CREATE FUNCTION app.rubric_criterion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF EXISTS (SELECT 1 FROM rubric r WHERE r.id = NEW.rubric_id AND r.created_at = now()) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'rubric criteria are fixed; publish a new rubric' USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER rubric_criterion_guard BEFORE INSERT OR UPDATE OR DELETE ON rubric_criterion
  FOR EACH ROW EXECUTE FUNCTION app.rubric_criterion_guard();

-- A rubric goes published -> archived; nothing else about it changes.
CREATE FUNCTION app.rubric_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.academy_id <> OLD.academy_id OR NEW.title <> OLD.title
     OR NEW.description IS DISTINCT FROM OLD.description OR NEW.based_on IS DISTINCT FROM OLD.based_on
     OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at
     OR NEW.discipline_code <> OLD.discipline_code THEN
    RAISE EXCEPTION 'a rubric is not edited; publish a new one' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (OLD.status = 'published' AND NEW.status = 'archived') THEN
    RAISE EXCEPTION 'rubric transition % -> % not allowed', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER rubric_transition BEFORE UPDATE ON rubric
  FOR EACH ROW EXECUTE FUNCTION app.rubric_transition();

-- Evaluations ---------------------------------------------------------------------------------
CREATE TABLE evaluation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  affiliation_id uuid NOT NULL,
  rubric_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('official', 'self')),
  -- Only self-assessments can be shared; official ones are always visible to the academy.
  shared_with_academy boolean NOT NULL DEFAULT false,
  session_id uuid,
  comment text CHECK (length(comment) <= 2000),
  evidence_note text CHECK (length(evidence_note) <= 1000),
  evaluator_account_id uuid NOT NULL REFERENCES account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'self' OR NOT shared_with_academy),
  CHECK (kind = 'official' OR session_id IS NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, affiliation_id) REFERENCES affiliation (tenant_id, id),
  FOREIGN KEY (tenant_id, rubric_id) REFERENCES rubric (tenant_id, id),
  FOREIGN KEY (tenant_id, session_id) REFERENCES class_session (tenant_id, id)
);
CREATE INDEX evaluation_affiliation ON evaluation (affiliation_id, created_at DESC);

CREATE TABLE evaluation_score (
  evaluation_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  rubric_id uuid NOT NULL,
  criterion_id uuid NOT NULL,
  score int NOT NULL CHECK (score BETWEEN 0 AND 10),
  PRIMARY KEY (evaluation_id, criterion_id),
  FOREIGN KEY (tenant_id, evaluation_id) REFERENCES evaluation (tenant_id, id),
  -- The criterion must belong to the evaluation's rubric (checked again by trigger with the row).
  FOREIGN KEY (rubric_id, criterion_id) REFERENCES rubric_criterion (rubric_id, id)
);

-- The private part of an official evaluation (US06, D03-18).
CREATE TABLE evaluation_private (
  evaluation_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  recommendation text NOT NULL CHECK (recommendation IN ('not_ready', 'progressing', 'ready')),
  note text CHECK (length(note) <= 1000),
  created_by uuid NOT NULL REFERENCES account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, evaluation_id) REFERENCES evaluation (tenant_id, id)
);

CREATE TRIGGER evaluation_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON evaluation
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_mutation();
CREATE TRIGGER evaluation_score_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON evaluation_score
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_mutation();
CREATE TRIGGER evaluation_private_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON evaluation_private
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_mutation();

-- An evaluation uses a published rubric of the student's own academy and an approved affiliation;
-- a session, if given, is of that academy too.
CREATE FUNCTION app.evaluation_shape() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM affiliation af JOIN rubric r ON r.academy_id = af.academy_id
                  WHERE af.id = NEW.affiliation_id AND af.tenant_id = NEW.tenant_id
                    AND af.status = 'approved' AND r.id = NEW.rubric_id AND r.status = 'published') THEN
    RAISE EXCEPTION 'evaluation needs a published rubric of the student''s academy'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM class_session s JOIN affiliation af ON af.academy_id = s.academy_id
        WHERE s.id = NEW.session_id AND af.id = NEW.affiliation_id) THEN
    RAISE EXCEPTION 'session of another academy' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER evaluation_shape BEFORE INSERT ON evaluation
  FOR EACH ROW EXECUTE FUNCTION app.evaluation_shape();

-- Scores copy tenant and rubric from their evaluation and stay inside the criterion's scale.
CREATE FUNCTION app.evaluation_score_fill() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e record; max_score int;
BEGIN
  SELECT tenant_id, rubric_id INTO e FROM evaluation WHERE id = NEW.evaluation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'evaluation not visible' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.tenant_id := e.tenant_id;
  NEW.rubric_id := e.rubric_id;
  SELECT scale_max INTO max_score FROM rubric_criterion
   WHERE id = NEW.criterion_id AND rubric_id = e.rubric_id;
  IF NOT FOUND OR NEW.score > max_score THEN
    RAISE EXCEPTION 'score outside the criterion scale' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER evaluation_score_fill BEFORE INSERT ON evaluation_score
  FOR EACH ROW EXECUTE FUNCTION app.evaluation_score_fill();

-- Complete or nothing: at commit every criterion of the rubric has exactly one score.
CREATE FUNCTION app.evaluation_complete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM evaluation_score s WHERE s.evaluation_id = NEW.id)
     <> (SELECT count(*) FROM rubric_criterion c WHERE c.rubric_id = NEW.rubric_id) THEN
    RAISE EXCEPTION 'an evaluation scores every criterion of its rubric'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER evaluation_complete AFTER INSERT ON evaluation
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.evaluation_complete();

-- Goals ---------------------------------------------------------------------------------------
-- Personal goals belong to the subject (no tenant). Instructor goals are set by teaching staff for
-- one affiliation and are visible to that academy and to the student. AI-suggested goals wait for
-- Sensei (E03); none can be written here.
CREATE TABLE goal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identity_id uuid NOT NULL REFERENCES martial_identity(id),
  tenant_id uuid,
  affiliation_id uuid,
  source text NOT NULL CHECK (source IN ('personal', 'instructor')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description text CHECK (length(description) <= 1000),
  technique_refs text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(technique_refs) <= 10
           AND array_to_string(technique_refs, ',') ~ '^(T[0-9]{3,4}(,T[0-9]{3,4})*)?$'),
  target_date date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'achieved', 'dropped')),
  created_by uuid NOT NULL REFERENCES account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_by uuid REFERENCES account(id),
  closed_at timestamptz,
  version int NOT NULL DEFAULT 1,
  CHECK ((source = 'personal') = (tenant_id IS NULL)),
  CHECK ((tenant_id IS NULL) = (affiliation_id IS NULL)),
  CHECK ((status = 'open') = (closed_at IS NULL AND closed_by IS NULL)),
  FOREIGN KEY (tenant_id, affiliation_id) REFERENCES affiliation (tenant_id, id)
);
CREATE INDEX goal_identity ON goal (identity_id, status);
CREATE INDEX goal_affiliation ON goal (affiliation_id, status);

CREATE FUNCTION app.goal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.affiliation_id IS NOT NULL THEN
      SELECT af.identity_id INTO NEW.identity_id FROM affiliation af
       WHERE af.id = NEW.affiliation_id AND af.tenant_id = NEW.tenant_id AND af.status = 'approved';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'goal for an approved student only' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.identity_id <> OLD.identity_id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.affiliation_id IS DISTINCT FROM OLD.affiliation_id OR NEW.source <> OLD.source
     OR NEW.title <> OLD.title OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.technique_refs <> OLD.technique_refs OR NEW.target_date IS DISTINCT FROM OLD.target_date
     OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'goal fields are immutable; close it and set a new one'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (OLD.status = 'open' AND NEW.status IN ('achieved', 'dropped')) THEN
    RAISE EXCEPTION 'goal transition % -> % not allowed', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'goal version must increment' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER goal_guard BEFORE INSERT OR UPDATE ON goal
  FOR EACH ROW EXECUTE FUNCTION app.goal_guard();

-- Graduations ---------------------------------------------------------------------------------
CREATE TABLE promotion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  affiliation_id uuid NOT NULL,
  identity_id uuid NOT NULL REFERENCES martial_identity(id),
  discipline_code text NOT NULL REFERENCES discipline(code),
  evaluation_id uuid NOT NULL,
  scheme_code text NOT NULL,
  level_code text NOT NULL,
  stripes int NOT NULL DEFAULT 0 CHECK (stripes BETWEEN 0 AND 10),
  -- The rank this promotion replaces, fixed when it is approved (NULL: no rank on record).
  from_scheme_code text,
  from_level_code text,
  from_stripes int,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected')),
  proposed_by uuid NOT NULL REFERENCES account(id),
  proposed_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES account(id),
  decided_at timestamptz,
  reject_reason text CHECK (reject_reason IN ('not_ready', 'needs_evaluation', 'wrong_rank', 'other')),
  version int NOT NULL DEFAULT 1,
  CHECK ((status = 'proposed') = (decided_by IS NULL AND decided_at IS NULL)),
  CHECK ((status = 'rejected') = (reject_reason IS NOT NULL)),
  CHECK ((from_level_code IS NULL) = (from_scheme_code IS NULL)
         AND (from_level_code IS NULL) = (from_stripes IS NULL)),
  CHECK (status = 'approved' OR from_level_code IS NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, affiliation_id) REFERENCES affiliation (tenant_id, id),
  FOREIGN KEY (tenant_id, evaluation_id) REFERENCES evaluation (tenant_id, id),
  FOREIGN KEY (scheme_code, level_code) REFERENCES rank_level (scheme_code, code),
  FOREIGN KEY (from_scheme_code, from_level_code) REFERENCES rank_level (scheme_code, code)
);
-- One open proposal per student and discipline.
CREATE UNIQUE INDEX promotion_one_proposed ON promotion (tenant_id, affiliation_id, discipline_code)
  WHERE status = 'proposed';
CREATE INDEX promotion_identity ON promotion (identity_id, discipline_code, decided_at DESC);

-- Current rank of an identity in a discipline, among the promotions the caller can see (staff:
-- their tenant; the subject: all of their own).
CREATE FUNCTION app.current_rank(identity uuid, discipline text)
RETURNS TABLE (scheme_code text, level_code text, stripes int, rank_position int, audience text)
LANGUAGE sql STABLE AS $$
  SELECT p.scheme_code, p.level_code, p.stripes, l.position, s.audience
    FROM promotion p
    JOIN rank_level l ON l.scheme_code = p.scheme_code AND l.code = p.level_code
    JOIN rank_scheme s ON s.code = p.scheme_code
   WHERE p.identity_id = identity AND p.discipline_code = discipline AND p.status = 'approved'
   ORDER BY p.decided_at DESC, p.id DESC
   LIMIT 1
$$;
GRANT EXECUTE ON FUNCTION app.current_rank(uuid, text) TO mas_runtime;

CREATE FUNCTION app.promotion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  subject_account uuid; minor boolean; lvl record; cur record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT af.identity_id, mi.account_id, af.subject_is_minor
      INTO NEW.identity_id, subject_account, minor
      FROM affiliation af JOIN martial_identity mi ON mi.id = af.identity_id
     WHERE af.id = NEW.affiliation_id AND af.tenant_id = NEW.tenant_id AND af.status = 'approved';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'promotion for an approved, visible student only' USING ERRCODE = 'check_violation';
    END IF;
    IF subject_account IS NOT DISTINCT FROM NEW.proposed_by THEN
      RAISE EXCEPTION 'nobody proposes their own promotion' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM evaluation e WHERE e.id = NEW.evaluation_id
                     AND e.affiliation_id = NEW.affiliation_id AND e.kind = 'official') THEN
      RAISE EXCEPTION 'a promotion rests on an official evaluation of the same student'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT s.discipline_code, s.audience, l.max_stripes INTO lvl
      FROM rank_level l JOIN rank_scheme s ON s.code = l.scheme_code
     WHERE l.scheme_code = NEW.scheme_code AND l.code = NEW.level_code AND s.active;
    IF NOT FOUND OR lvl.discipline_code <> NEW.discipline_code OR NEW.stripes > lvl.max_stripes THEN
      RAISE EXCEPTION 'unknown rank for this discipline' USING ERRCODE = 'check_violation';
    END IF;
    IF lvl.audience = 'youth' AND NOT minor THEN
      RAISE EXCEPTION 'youth ranks are for minors' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.tenant_id <> OLD.tenant_id OR NEW.affiliation_id <> OLD.affiliation_id
     OR NEW.identity_id <> OLD.identity_id OR NEW.discipline_code <> OLD.discipline_code
     OR NEW.evaluation_id <> OLD.evaluation_id OR NEW.scheme_code <> OLD.scheme_code
     OR NEW.level_code <> OLD.level_code OR NEW.stripes <> OLD.stripes
     OR NEW.proposed_by <> OLD.proposed_by OR NEW.proposed_at <> OLD.proposed_at THEN
    RAISE EXCEPTION 'promotion fields are immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (OLD.status = 'proposed' AND NEW.status IN ('approved', 'rejected')) THEN
    RAISE EXCEPTION 'promotion transition % -> % not allowed', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'promotion version must increment' USING ERRCODE = 'check_violation';
  END IF;
  SELECT mi.account_id INTO subject_account FROM martial_identity mi WHERE mi.id = NEW.identity_id;
  IF subject_account IS NOT DISTINCT FROM NEW.decided_by THEN
    RAISE EXCEPTION 'nobody decides their own promotion' USING ERRCODE = 'check_violation';
  END IF;
  NEW.from_scheme_code := NULL; NEW.from_level_code := NULL; NEW.from_stripes := NULL;
  IF NEW.status = 'approved' THEN
    -- Must be higher than the rank on record: same scheme and a later belt or more stripes, or the
    -- move from a youth scheme to the adult one. Never down, never sideways.
    SELECT * INTO cur FROM app.current_rank(NEW.identity_id, NEW.discipline_code);
    IF FOUND THEN
      SELECT l.position, s.audience INTO lvl FROM rank_level l JOIN rank_scheme s ON s.code = l.scheme_code
       WHERE l.scheme_code = NEW.scheme_code AND l.code = NEW.level_code;
      IF NOT ((cur.scheme_code = NEW.scheme_code
               AND (lvl.position, NEW.stripes) > (cur.rank_position, cur.stripes))
              OR (cur.audience = 'youth' AND lvl.audience = 'adult')) THEN
        RAISE EXCEPTION 'a promotion is higher than the current rank' USING ERRCODE = 'check_violation';
      END IF;
      NEW.from_scheme_code := cur.scheme_code;
      NEW.from_level_code := cur.level_code;
      NEW.from_stripes := cur.stripes;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER promotion_guard BEFORE INSERT OR UPDATE ON promotion
  FOR EACH ROW EXECUTE FUNCTION app.promotion_guard();
-- Decided promotions are history: no runtime role deletes them (no DELETE grant); the owner
-- role is stopped too, except for the sanctioned demo reset.
CREATE FUNCTION app.promotion_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'proposed' AND current_setting('app.demo_reset', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'decided promotions are history' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER promotion_no_delete BEFORE DELETE ON promotion
  FOR EACH ROW EXECUTE FUNCTION app.promotion_no_delete();

-- RLS ----------------------------------------------------------------------------------------
ALTER TABLE rank_scheme ENABLE ROW LEVEL SECURITY;        ALTER TABLE rank_scheme FORCE ROW LEVEL SECURITY;
ALTER TABLE rank_level ENABLE ROW LEVEL SECURITY;         ALTER TABLE rank_level FORCE ROW LEVEL SECURITY;
ALTER TABLE rubric ENABLE ROW LEVEL SECURITY;             ALTER TABLE rubric FORCE ROW LEVEL SECURITY;
ALTER TABLE rubric_criterion ENABLE ROW LEVEL SECURITY;   ALTER TABLE rubric_criterion FORCE ROW LEVEL SECURITY;
ALTER TABLE evaluation ENABLE ROW LEVEL SECURITY;         ALTER TABLE evaluation FORCE ROW LEVEL SECURITY;
ALTER TABLE evaluation_score ENABLE ROW LEVEL SECURITY;   ALTER TABLE evaluation_score FORCE ROW LEVEL SECURITY;
ALTER TABLE evaluation_private ENABLE ROW LEVEL SECURITY; ALTER TABLE evaluation_private FORCE ROW LEVEL SECURITY;
ALTER TABLE goal ENABLE ROW LEVEL SECURITY;               ALTER TABLE goal FORCE ROW LEVEL SECURITY;
ALTER TABLE promotion ENABLE ROW LEVEL SECURITY;          ALTER TABLE promotion FORCE ROW LEVEL SECURITY;

CREATE POLICY rank_scheme_read ON rank_scheme FOR SELECT TO mas_runtime USING (true);
CREATE POLICY rank_level_read ON rank_level FOR SELECT TO mas_runtime USING (true);

-- Rubrics: written by teaching staff of the tenant; read by its staff and, once published, by its
-- approved students from the subject side (to self-assess).
CREATE POLICY tenant_read ON rubric FOR SELECT TO mas_runtime USING (tenant_id = app.current_tenant());
CREATE POLICY teaching_write ON rubric FOR INSERT TO mas_runtime
  WITH CHECK (tenant_id = app.current_tenant() AND created_by = app.current_account()
              AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer']));
CREATE POLICY teaching_archive ON rubric FOR UPDATE TO mas_runtime
  USING (tenant_id = app.current_tenant() AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer']))
  WITH CHECK (tenant_id = app.current_tenant());
CREATE POLICY rubric_for_students ON rubric FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND status = 'published'
         AND academy_id IN (SELECT af.academy_id FROM affiliation af WHERE af.status = 'approved'));
CREATE POLICY criterion_read ON rubric_criterion FOR SELECT TO mas_runtime
  USING (rubric_id IN (SELECT r.id FROM rubric r));
CREATE POLICY criterion_write ON rubric_criterion FOR INSERT TO mas_runtime
  WITH CHECK (tenant_id = app.current_tenant()
              AND rubric_id IN (SELECT r.id FROM rubric r WHERE r.created_by = app.current_account()));

-- Evaluations seen from the tenant: official ones and self-assessments the student shared, for
-- the teaching staff only.
CREATE POLICY teaching_read ON evaluation FOR SELECT TO mas_runtime
  USING (tenant_id = app.current_tenant() AND (kind = 'official' OR shared_with_academy)
         AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer']));
CREATE POLICY teaching_record ON evaluation FOR INSERT TO mas_runtime
  WITH CHECK (tenant_id = app.current_tenant() AND kind = 'official'
              AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer']));
-- Seen from the subject: the holder (or a minor's verified guardian) sees all their evaluations.
CREATE POLICY subject_read ON evaluation FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND affiliation_id IN (SELECT af.id FROM affiliation af));
-- Self-assessments: adults only, by the holder themselves (a guardian's opinion is not "self").
CREATE POLICY subject_self_assess ON evaluation FOR INSERT TO mas_runtime
  WITH CHECK (app.current_tenant() IS NULL AND kind = 'self' AND EXISTS (
    SELECT 1 FROM affiliation af JOIN martial_identity mi ON mi.id = af.identity_id
     WHERE af.id = evaluation.affiliation_id AND af.tenant_id = evaluation.tenant_id
       AND mi.account_id = app.current_account() AND NOT mi.is_minor));
-- Whatever the path, the evaluator is the caller.
CREATE POLICY evaluation_insert_shape ON evaluation AS RESTRICTIVE FOR INSERT TO mas_runtime
  WITH CHECK (evaluator_account_id = app.current_account());
-- Minors: no consent, no evaluations for anyone in the tenant (same rule as attendance).
CREATE POLICY evaluation_minor_consent ON evaluation AS RESTRICTIVE TO mas_runtime
  USING (app.current_tenant() IS NULL OR EXISTS (SELECT 1 FROM affiliation af
          WHERE af.id = evaluation.affiliation_id
            AND (NOT af.subject_is_minor
                 OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation'))))
  WITH CHECK (app.current_tenant() IS NULL OR EXISTS (SELECT 1 FROM affiliation af
          WHERE af.id = evaluation.affiliation_id
            AND (NOT af.subject_is_minor
                 OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation'))));

CREATE POLICY score_read ON evaluation_score FOR SELECT TO mas_runtime
  USING (evaluation_id IN (SELECT e.id FROM evaluation e));
CREATE POLICY score_write ON evaluation_score FOR INSERT TO mas_runtime
  WITH CHECK (evaluation_id IN (SELECT e.id FROM evaluation e
                                 WHERE e.evaluator_account_id = app.current_account()));

-- Private indicators: teaching staff of the tenant, nobody else, never from the subject side.
CREATE POLICY teaching_only ON evaluation_private TO mas_runtime
  USING (tenant_id = app.current_tenant()
         AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer'])
         AND evaluation_id IN (SELECT e.id FROM evaluation e))
  WITH CHECK (tenant_id = app.current_tenant() AND created_by = app.current_account()
              AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer'])
              AND evaluation_id IN (SELECT e.id FROM evaluation e
                                     WHERE e.kind = 'official'
                                       AND e.evaluator_account_id = app.current_account()));

-- Goals.
CREATE POLICY personal_own ON goal TO mas_runtime
  USING (app.current_tenant() IS NULL AND source = 'personal' AND app.may_act_for(identity_id))
  WITH CHECK (app.current_tenant() IS NULL AND source = 'personal' AND app.may_act_for(identity_id));
CREATE POLICY instructor_goal_subject_read ON goal FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND source = 'instructor'
         AND affiliation_id IN (SELECT af.id FROM affiliation af));
CREATE POLICY instructor_goal_staff ON goal TO mas_runtime
  USING (tenant_id = app.current_tenant()
         AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer']))
  WITH CHECK (tenant_id = app.current_tenant() AND source = 'instructor'
              AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer']));
CREATE POLICY goal_insert_shape ON goal AS RESTRICTIVE FOR INSERT TO mas_runtime
  WITH CHECK (created_by = app.current_account() AND status = 'open' AND version = 1);
CREATE POLICY goal_close_shape ON goal AS RESTRICTIVE FOR UPDATE TO mas_runtime
  USING (true) WITH CHECK (closed_by = app.current_account());
CREATE POLICY goal_minor_consent ON goal AS RESTRICTIVE TO mas_runtime
  USING (tenant_id IS NULL OR app.current_tenant() IS NULL OR EXISTS (SELECT 1 FROM affiliation af
          WHERE af.id = goal.affiliation_id
            AND (NOT af.subject_is_minor
                 OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation'))))
  WITH CHECK (tenant_id IS NULL OR app.current_tenant() IS NULL OR EXISTS (SELECT 1 FROM affiliation af
          WHERE af.id = goal.affiliation_id
            AND (NOT af.subject_is_minor
                 OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation'))));

-- Promotions: proposed by teaching staff, decided by a master issuer of the tenant. The subject
-- sees only approved ones (a proposal is not a rank, US02 "pendiente hasta confirmación").
CREATE POLICY teaching_read ON promotion FOR SELECT TO mas_runtime
  USING (tenant_id = app.current_tenant()
         AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer']));
CREATE POLICY teaching_propose ON promotion FOR INSERT TO mas_runtime
  WITH CHECK (tenant_id = app.current_tenant() AND status = 'proposed' AND version = 1
              AND proposed_by = app.current_account() AND decided_by IS NULL
              AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer']));
CREATE POLICY master_decides ON promotion FOR UPDATE TO mas_runtime
  USING (tenant_id = app.current_tenant() AND app.has_tenant_role(ARRAY['master_issuer']))
  WITH CHECK (tenant_id = app.current_tenant() AND decided_by = app.current_account()
              AND app.has_tenant_role(ARRAY['master_issuer']));
CREATE POLICY subject_read_approved ON promotion FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND status = 'approved'
         AND affiliation_id IN (SELECT af.id FROM affiliation af));
CREATE POLICY promotion_minor_consent ON promotion AS RESTRICTIVE TO mas_runtime
  USING (app.current_tenant() IS NULL OR EXISTS (SELECT 1 FROM affiliation af
          WHERE af.id = promotion.affiliation_id
            AND (NOT af.subject_is_minor
                 OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation'))))
  WITH CHECK (EXISTS (SELECT 1 FROM affiliation af
          WHERE af.id = promotion.affiliation_id
            AND (NOT af.subject_is_minor
                 OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation'))));

-- Audit of subject-side goal changes (global data, no tenant), only for identities one acts for.
CREATE POLICY audit_personal_goal ON audit_log FOR INSERT TO mas_runtime
  WITH CHECK (actor_account_id = app.current_account() AND app.current_tenant() IS NULL
              AND tenant_id IS NULL AND resource_type = 'martial_identity'
              AND action LIKE 'goal.%' AND app.may_act_for(resource_id));

GRANT SELECT ON rank_scheme, rank_level TO mas_runtime;
GRANT SELECT, INSERT ON rubric, rubric_criterion, evaluation, evaluation_score, evaluation_private,
  goal, promotion TO mas_runtime;
GRANT UPDATE (status, version) ON rubric TO mas_runtime;
GRANT UPDATE (status, closed_by, closed_at, version) ON goal TO mas_runtime;
GRANT UPDATE (status, decided_by, decided_at, reject_reason, from_scheme_code, from_level_code,
              from_stripes, version) ON promotion TO mas_runtime;
