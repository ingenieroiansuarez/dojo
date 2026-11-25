-- E02-02 (part 2): goals and graduations, on top of 0010 (rubrics and evaluations).
-- D03-08 (objetivos personales y del maestro; los sugeridos por IA esperan a Sensei), D01-06
-- (graduaciones por maestros autorizados), US02 (ascenso con autoridad y evaluación).
--
-- How it works:
-- * Personal goals belong to the subject (no tenant) and the academy never sees them. Instructor
--   goals are set by teaching staff for one affiliation, visible to that academy and the student.
-- * A graduation (promotion) is proposed by teaching staff on an official evaluation that a master
--   already approved, and decided by a master issuer of the tenant (Ian, 2026-11-25: the issuer may
--   approve one they proposed; nobody proposes or decides their own). Nothing promotes
--   automatically: no path from attendance, XP, AI or indicators to an approved promotion other
--   than that explicit decision. Approved promotions are immutable history; revoking one is E01-05
--   (two approvers) and the signed credential is E01-03.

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

-- The rank an approved promotion gives, without anything private about how it was earned: no
-- evaluation, proposer, decider or academy. Written by the approval itself (trigger below) and
-- read across academies (Ian, 2026-11-25: an academy sees the belt a student earned elsewhere), so
-- that no academy approves a rank lower than one held in another. Evaluations, indicators and the
-- promotion rows themselves stay inside their tenant.
CREATE TABLE rank_record (
  promotion_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  identity_id uuid NOT NULL REFERENCES martial_identity(id),
  discipline_code text NOT NULL REFERENCES discipline(code),
  scheme_code text NOT NULL,
  level_code text NOT NULL,
  stripes int NOT NULL CHECK (stripes BETWEEN 0 AND 10),
  decided_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, promotion_id) REFERENCES promotion (tenant_id, id),
  FOREIGN KEY (scheme_code, level_code) REFERENCES rank_level (scheme_code, code)
);
CREATE INDEX rank_record_identity ON rank_record (identity_id, discipline_code);
CREATE TRIGGER rank_record_append_only BEFORE UPDATE OR TRUNCATE ON rank_record
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_mutation();

-- Current rank of an identity in a discipline: the highest rank on record across academies, as far
-- as the caller may see it (staff: students of their tenant; the subject: their own). Highest, not
-- latest. No SECURITY DEFINER (foundation gate): visibility comes from rank_record's policies.
CREATE FUNCTION app.current_rank(identity uuid, discipline text)
RETURNS TABLE (scheme_code text, level_code text, stripes int, rank_position int, audience text,
               since timestamptz)
LANGUAGE sql STABLE AS $$
  SELECT r.scheme_code, r.level_code, r.stripes, l.position, s.audience, r.decided_at
    FROM rank_record r
    JOIN rank_level l ON l.scheme_code = r.scheme_code AND l.code = r.level_code
    JOIN rank_scheme s ON s.code = r.scheme_code
   WHERE r.identity_id = identity AND r.discipline_code = discipline
   ORDER BY s.audience = 'adult' DESC, l.position DESC, r.stripes DESC, r.decided_at DESC
   LIMIT 1
$$;
GRANT EXECUTE ON FUNCTION app.current_rank(uuid, text) TO mas_runtime;

-- Transaction-scoped lock on an identity's rank in a discipline (released at commit or rollback).
CREATE FUNCTION app.lock_rank(identity uuid, discipline text) RETURNS void LANGUAGE sql AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('rank:' || identity::text || ':' || discipline, 0))
$$;
GRANT EXECUTE ON FUNCTION app.lock_rank(uuid, text) TO mas_runtime;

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
                     AND e.affiliation_id = NEW.affiliation_id AND e.kind = 'official'
                     AND e.status = 'approved') THEN
      RAISE EXCEPTION 'a promotion rests on an approved official evaluation of the same student'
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
    -- One approval at a time per identity and discipline, across academies, until commit: a
    -- concurrent approval elsewhere waits and then reads this one's rank_record.
    PERFORM app.lock_rank(NEW.identity_id, NEW.discipline_code);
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

-- The approval writes the portable rank in the same transaction.
CREATE FUNCTION app.promotion_record_rank() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'approved' AND OLD.status = 'proposed' THEN
    INSERT INTO rank_record (promotion_id, tenant_id, identity_id, discipline_code, scheme_code,
                             level_code, stripes, decided_at)
    VALUES (NEW.id, NEW.tenant_id, NEW.identity_id, NEW.discipline_code, NEW.scheme_code,
            NEW.level_code, NEW.stripes, NEW.decided_at);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER promotion_record_rank AFTER UPDATE ON promotion
  FOR EACH ROW EXECUTE FUNCTION app.promotion_record_rank();
CREATE FUNCTION app.rank_record_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.demo_reset', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'ranks on record are history' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER rank_record_no_delete BEFORE DELETE ON rank_record
  FOR EACH ROW EXECUTE FUNCTION app.rank_record_no_delete();


-- RLS ----------------------------------------------------------------------------------------
ALTER TABLE rank_scheme ENABLE ROW LEVEL SECURITY;        ALTER TABLE rank_scheme FORCE ROW LEVEL SECURITY;
ALTER TABLE rank_level ENABLE ROW LEVEL SECURITY;         ALTER TABLE rank_level FORCE ROW LEVEL SECURITY;
ALTER TABLE goal ENABLE ROW LEVEL SECURITY;               ALTER TABLE goal FORCE ROW LEVEL SECURITY;
ALTER TABLE promotion ENABLE ROW LEVEL SECURITY;          ALTER TABLE promotion FORCE ROW LEVEL SECURITY;
ALTER TABLE rank_record ENABLE ROW LEVEL SECURITY;        ALTER TABLE rank_record FORCE ROW LEVEL SECURITY;

CREATE POLICY rank_scheme_read ON rank_scheme FOR SELECT TO mas_runtime USING (true);
CREATE POLICY rank_level_read ON rank_level FOR SELECT TO mas_runtime USING (true);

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

-- Ranks on record: written only by the approval of a promotion of the active tenant; read by the
-- teaching staff of any academy where the student is approved (whatever academy granted the rank)
-- and by the subject. Minors: only with live consent for the reading tenant.
CREATE POLICY rank_from_approval ON rank_record FOR INSERT TO mas_runtime
  WITH CHECK (tenant_id = app.current_tenant() AND app.has_tenant_role(ARRAY['master_issuer'])
              AND promotion_id IN (SELECT p.id FROM promotion p WHERE p.status = 'approved'
                                     AND p.decided_by = app.current_account()));
CREATE POLICY rank_staff_read ON rank_record FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NOT NULL
         AND app.has_tenant_role(ARRAY['owner', 'instructor', 'master_issuer'])
         AND EXISTS (SELECT 1 FROM affiliation af
                      WHERE af.identity_id = rank_record.identity_id
                        AND af.tenant_id = app.current_tenant() AND af.status = 'approved'
                        AND (NOT af.subject_is_minor
                             OR app.has_consent(af.identity_id, af.tenant_id,
                                                'minor_tenant_participation'))));
CREATE POLICY rank_subject_read ON rank_record FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id));

-- Audit of subject-side goal changes (global data, no tenant), only for identities one acts for.
CREATE POLICY audit_personal_goal ON audit_log FOR INSERT TO mas_runtime
  WITH CHECK (actor_account_id = app.current_account() AND app.current_tenant() IS NULL
              AND tenant_id IS NULL AND resource_type = 'martial_identity'
              AND action LIKE 'goal.%' AND app.may_act_for(resource_id));

GRANT SELECT ON rank_scheme, rank_level TO mas_runtime;
GRANT SELECT, INSERT ON goal, promotion TO mas_runtime;
-- Which academy granted a rank, and through which promotion, is not readable from rank_record.
GRANT INSERT ON rank_record TO mas_runtime;
GRANT SELECT (identity_id, discipline_code, scheme_code, level_code, stripes, decided_at)
  ON rank_record TO mas_runtime;
GRANT UPDATE (status, closed_by, closed_at, version) ON goal TO mas_runtime;
GRANT UPDATE (status, decided_by, decided_at, reject_reason, from_scheme_code, from_level_code,
              from_stripes, version) ON promotion TO mas_runtime;
