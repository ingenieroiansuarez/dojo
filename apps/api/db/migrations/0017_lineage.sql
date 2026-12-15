-- E01-02 (part 2): collaborative lineage.
-- D02-07 (linaje colaborativo, explorable, con fuentes y validación). domain.md: "Linaje no asume
-- relaciones no confirmadas, evita ciclos en relaciones de maestro emisor; testimonios no equivalen
-- a ascensos oficiales".
--
-- How it works:
-- * Taking part is opt-in. An adult publishes a lineage profile: the name they want shown in the
--   lineage and whether it is visible. Minors never get one (no public profile, CLAUDE.md), so
--   they never appear in the lineage.
-- * An edge says "teacher -> student" in one discipline: trained_under (a period) or promoted_by
--   (a rank, with an optional date). Either end proposes it; the proposing end counts as
--   confirmed, the other end confirms or rejects. Nothing else confirms an edge: no academy, no
--   third party, no vote. Either end may withdraw a confirmed edge later.
-- * Only confirmed edges between two visible profiles are visible to everyone signed in. Pending,
--   rejected and withdrawn edges are seen only by their two ends.
-- * Sources (an https link, never fetched, or a citation such as a book and page) are added by
--   either end and show who added them.
-- * No cycles: confirming an edge fails if the student already is, through confirmed edges of the
--   same discipline, a teacher of the teacher. The check sees every confirmed edge because a
--   profile cannot be hidden while it has confirmed edges (withdraw them first) and edges are
--   confirmed only between visible profiles (hiding and confirming share a lock per person). An
--   advisory lock per discipline serializes confirmations.
-- * Nothing here writes rank_record or promotion: a promoted_by edge is a statement two people
--   confirm, not a rank granted on the platform.
-- * Policies never read lineage_edge from lineage_profile or the other way round in a cycle:
--   edge and source policies read profiles and edges; the profile policy reads nothing else.

CREATE TABLE lineage_profile (
  identity_id uuid PRIMARY KEY REFERENCES martial_identity (id),
  display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 2 AND 120),
  visible boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES account (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL REFERENCES account (id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1
);
CREATE INDEX lineage_profile_name ON lineage_profile (lower(display_name)) WHERE visible;

CREATE TABLE lineage_edge (
  id uuid PRIMARY KEY,
  discipline_code text NOT NULL REFERENCES discipline (code),
  teacher_identity_id uuid NOT NULL REFERENCES lineage_profile (identity_id),
  student_identity_id uuid NOT NULL REFERENCES lineage_profile (identity_id),
  relation text NOT NULL CHECK (relation IN ('trained_under', 'promoted_by')),
  -- relation = 'trained_under'
  started_on date,
  ended_on date,
  -- relation = 'promoted_by'
  scheme_code text,
  level_code text,
  promoted_on date,
  proposed_by_identity uuid NOT NULL,
  proposed_by uuid NOT NULL REFERENCES account (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  teacher_confirmed_at timestamptz,
  student_confirmed_at timestamptz,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'rejected', 'withdrawn')),
  closed_by uuid REFERENCES account (id),
  closed_at timestamptz,
  version int NOT NULL DEFAULT 1,
  CHECK (teacher_identity_id <> student_identity_id),
  CHECK (proposed_by_identity IN (teacher_identity_id, student_identity_id)),
  CHECK (relation <> 'promoted_by' OR (scheme_code IS NOT NULL AND level_code IS NOT NULL
                                       AND started_on IS NULL AND ended_on IS NULL)),
  CHECK (relation <> 'trained_under' OR (scheme_code IS NULL AND level_code IS NULL
                                         AND promoted_on IS NULL)),
  CHECK (ended_on IS NULL OR started_on IS NULL OR ended_on >= started_on),
  CHECK ((status = 'confirmed') = (teacher_confirmed_at IS NOT NULL
                                   AND student_confirmed_at IS NOT NULL
                                   AND closed_at IS NULL)),
  CHECK ((status IN ('rejected', 'withdrawn')) = (closed_at IS NOT NULL AND closed_by IS NOT NULL)),
  FOREIGN KEY (scheme_code, level_code) REFERENCES rank_level (scheme_code, code)
);
-- One live statement per pair, relation and rank. Unique checks ignore RLS, so the error is
-- turned into a generic conflict by the API and reveals nothing the caller could not propose.
CREATE UNIQUE INDEX lineage_edge_one_live ON lineage_edge
  (discipline_code, teacher_identity_id, student_identity_id, relation, coalesce(level_code, ''))
  WHERE status IN ('pending', 'confirmed');
CREATE INDEX lineage_edge_teacher ON lineage_edge (teacher_identity_id) WHERE status = 'confirmed';
CREATE INDEX lineage_edge_student ON lineage_edge (student_identity_id) WHERE status = 'confirmed';

CREATE TABLE lineage_source (
  id uuid PRIMARY KEY,
  edge_id uuid NOT NULL REFERENCES lineage_edge (id) ON DELETE CASCADE,
  added_by_identity uuid NOT NULL REFERENCES martial_identity (id),
  added_by uuid NOT NULL REFERENCES account (id),
  kind text NOT NULL CHECK (kind IN ('link', 'citation')),
  -- kind = 'link': a page the person points to. Never fetched by the platform.
  url text CHECK (length(url) <= 500
                  AND url ~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[^[:space:]]*)?$'),
  -- kind = 'citation': a book, magazine, certificate text or archive reference.
  citation text CHECK (length(btrim(citation)) BETWEEN 3 AND 300),
  label text CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'link') = (url IS NOT NULL)),
  CHECK ((kind = 'citation') = (citation IS NOT NULL))
);
CREATE INDEX lineage_source_edge ON lineage_source (edge_id, created_at);

-- Hiding a profile and confirming one of its edges serialize on this lock (a row lock on the
-- other person's profile is not available: RLS lets only the holder lock it).
CREATE FUNCTION app.lineage_lock_profile(identity uuid) RETURNS void LANGUAGE sql AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('lineage_profile:' || identity::text, 0))
$$;
GRANT EXECUTE ON FUNCTION app.lineage_lock_profile(uuid) TO mas_runtime;

-- Profiles: adults only; never hidden while confirmed edges hang from them.
CREATE FUNCTION app.lineage_profile_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM martial_identity mi
                    WHERE mi.id = NEW.identity_id AND NOT mi.is_minor) THEN
      RAISE EXCEPTION 'minors have no lineage profile' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.version <> 1 THEN
      RAISE EXCEPTION 'lineage profile starts at version 1' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.identity_id <> OLD.identity_id OR NEW.created_by <> OLD.created_by
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'lineage profile owner is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'lineage profile version must increment' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.visible AND NOT NEW.visible THEN
    -- Same lock a confirmation takes for each end: whichever commits first, the other sees it
    -- (each query below takes a fresh snapshot, READ COMMITTED).
    PERFORM app.lineage_lock_profile(NEW.identity_id);
    IF EXISTS (SELECT 1 FROM lineage_edge e WHERE e.status = 'confirmed'
                  AND NEW.identity_id IN (e.teacher_identity_id, e.student_identity_id)) THEN
      RAISE EXCEPTION 'withdraw confirmed lineage before hiding the profile'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lineage_profile_guard BEFORE INSERT OR UPDATE ON lineage_profile
  FOR EACH ROW EXECUTE FUNCTION app.lineage_profile_guard();

-- Whether the caller acts for either end, ignoring any tenant in the session.
CREATE FUNCTION app.lineage_end(teacher uuid, student uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT app.may_act_for(teacher) OR app.may_act_for(student)
$$;
GRANT EXECUTE ON FUNCTION app.lineage_end(uuid, uuid) TO mas_runtime;

CREATE FUNCTION app.lineage_profiles_visible(teacher uuid, student uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT (SELECT count(*) FROM lineage_profile p
           WHERE p.identity_id IN (teacher, student) AND p.visible) = 2
$$;
GRANT EXECUTE ON FUNCTION app.lineage_profiles_visible(uuid, uuid) TO mas_runtime;

-- Edges: shape on insert (both profiles visible, the proposing end confirmed, a real rank and
-- sane dates) and the only transitions afterwards.
CREATE FUNCTION app.lineage_edge_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  lvl record;
  me_teacher boolean;
  me_student boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT app.lineage_profiles_visible(NEW.teacher_identity_id, NEW.student_identity_id) THEN
      RAISE EXCEPTION 'both people need a visible lineage profile'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT app.may_act_for(NEW.proposed_by_identity) THEN
      RAISE EXCEPTION 'propose lineage only for yourself' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF coalesce(NEW.started_on, NEW.promoted_on) > current_date
       OR coalesce(NEW.started_on, NEW.promoted_on) < date '1900-01-01'
       OR NEW.ended_on > current_date THEN
      RAISE EXCEPTION 'lineage dates out of range' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.relation = 'promoted_by' THEN
      SELECT s.discipline_code INTO lvl FROM rank_level l JOIN rank_scheme s ON s.code = l.scheme_code
       WHERE l.scheme_code = NEW.scheme_code AND l.code = NEW.level_code;
      IF NOT FOUND OR lvl.discipline_code <> NEW.discipline_code THEN
        RAISE EXCEPTION 'unknown rank for this discipline' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    NEW.status := 'pending';
    NEW.version := 1;
    NEW.closed_at := NULL;
    NEW.closed_by := NULL;
    NEW.teacher_confirmed_at := CASE WHEN NEW.proposed_by_identity = NEW.teacher_identity_id
                                     THEN now() END;
    NEW.student_confirmed_at := CASE WHEN NEW.proposed_by_identity = NEW.student_identity_id
                                     THEN now() END;
    RETURN NEW;
  END IF;

  IF NEW.id <> OLD.id OR NEW.discipline_code <> OLD.discipline_code
     OR NEW.teacher_identity_id <> OLD.teacher_identity_id
     OR NEW.student_identity_id <> OLD.student_identity_id OR NEW.relation <> OLD.relation
     OR NEW.started_on IS DISTINCT FROM OLD.started_on OR NEW.ended_on IS DISTINCT FROM OLD.ended_on
     OR NEW.scheme_code IS DISTINCT FROM OLD.scheme_code
     OR NEW.level_code IS DISTINCT FROM OLD.level_code
     OR NEW.promoted_on IS DISTINCT FROM OLD.promoted_on
     OR NEW.proposed_by_identity <> OLD.proposed_by_identity OR NEW.proposed_by <> OLD.proposed_by
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a lineage statement is not edited; withdraw it and propose another'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'lineage version must increment' USING ERRCODE = 'check_violation';
  END IF;
  me_teacher := app.may_act_for(OLD.teacher_identity_id);
  me_student := app.may_act_for(OLD.student_identity_id);

  IF OLD.status = 'pending' AND NEW.status = 'confirmed' THEN
    -- Only the end that has not confirmed yet, and only for its own side.
    IF NOT ((OLD.teacher_confirmed_at IS NULL AND me_teacher
             AND NEW.teacher_confirmed_at IS NOT NULL
             AND NEW.student_confirmed_at IS NOT DISTINCT FROM OLD.student_confirmed_at)
         OR (OLD.student_confirmed_at IS NULL AND me_student
             AND NEW.student_confirmed_at IS NOT NULL
             AND NEW.teacher_confirmed_at IS NOT DISTINCT FROM OLD.teacher_confirmed_at)) THEN
      RAISE EXCEPTION 'only the other person confirms' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- Locks both ends (in a fixed order) against a concurrent hide, then checks visibility.
    PERFORM app.lineage_lock_profile(least(OLD.teacher_identity_id, OLD.student_identity_id));
    PERFORM app.lineage_lock_profile(greatest(OLD.teacher_identity_id, OLD.student_identity_id));
    IF NOT app.lineage_profiles_visible(OLD.teacher_identity_id, OLD.student_identity_id) THEN
      RAISE EXCEPTION 'both people need a visible lineage profile'
        USING ERRCODE = 'check_violation';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('lineage:' || OLD.discipline_code, 0));
    IF EXISTS (
      WITH RECURSIVE below (identity_id, depth) AS (
        SELECT OLD.student_identity_id, 0
        UNION
        SELECT e.student_identity_id, b.depth + 1
          FROM lineage_edge e JOIN below b ON e.teacher_identity_id = b.identity_id
         WHERE e.status = 'confirmed' AND e.discipline_code = OLD.discipline_code
           AND b.depth < 200)
      SELECT 1 FROM below WHERE identity_id = OLD.teacher_identity_id) THEN
      RAISE EXCEPTION 'this would make someone their own teacher' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'pending' AND NEW.status = 'rejected' THEN
    IF NOT ((OLD.teacher_confirmed_at IS NULL AND me_teacher)
            OR (OLD.student_confirmed_at IS NULL AND me_student)) THEN
      RAISE EXCEPTION 'only the other person rejects' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('pending', 'confirmed') AND NEW.status = 'withdrawn' THEN
    IF OLD.status = 'pending' AND NOT app.may_act_for(OLD.proposed_by_identity) THEN
      RAISE EXCEPTION 'only who proposed withdraws a pending statement'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT (me_teacher OR me_student) THEN
      RAISE EXCEPTION 'only its two people withdraw a lineage statement'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'invalid lineage transition % -> %', OLD.status, NEW.status
    USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER lineage_edge_guard BEFORE INSERT OR UPDATE ON lineage_edge
  FOR EACH ROW EXECUTE FUNCTION app.lineage_edge_guard();

-- Sources: by one of the edge's two people, on a live edge, at most 10 per edge.
CREATE FUNCTION app.lineage_source_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ed record;
BEGIN
  SELECT e.teacher_identity_id, e.student_identity_id, e.status INTO ed
    FROM lineage_edge e WHERE e.id = NEW.edge_id;
  IF NOT FOUND OR ed.status NOT IN ('pending', 'confirmed') THEN
    RAISE EXCEPTION 'lineage statement not found' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.added_by_identity NOT IN (ed.teacher_identity_id, ed.student_identity_id) THEN
    RAISE EXCEPTION 'only its two people add sources' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('lineage_source:' || NEW.edge_id::text, 0));
  IF (SELECT count(*) FROM lineage_source s WHERE s.edge_id = NEW.edge_id) >= 10 THEN
    RAISE EXCEPTION 'at most 10 sources per lineage statement' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lineage_source_guard BEFORE INSERT ON lineage_source
  FOR EACH ROW EXECUTE FUNCTION app.lineage_source_guard();
CREATE TRIGGER lineage_source_immutable BEFORE UPDATE OR TRUNCATE ON lineage_source
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_mutation();

-- RLS ----------------------------------------------------------------------------------------
ALTER TABLE lineage_profile ENABLE ROW LEVEL SECURITY; ALTER TABLE lineage_profile FORCE ROW LEVEL SECURITY;
ALTER TABLE lineage_edge ENABLE ROW LEVEL SECURITY;    ALTER TABLE lineage_edge FORCE ROW LEVEL SECURITY;
ALTER TABLE lineage_source ENABLE ROW LEVEL SECURITY;  ALTER TABLE lineage_source FORCE ROW LEVEL SECURITY;

-- Visible profiles are readable by anyone signed in; the holder always sees their own.
CREATE POLICY read_visible ON lineage_profile FOR SELECT TO mas_runtime
  USING (app.current_account() IS NOT NULL AND (visible OR app.may_act_for(identity_id)));
CREATE POLICY holder_insert ON lineage_profile FOR INSERT TO mas_runtime
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(identity_id)
              AND created_by = app.current_account() AND updated_by = app.current_account());
CREATE POLICY holder_update ON lineage_profile FOR UPDATE TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id))
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(identity_id)
              AND updated_by = app.current_account());

CREATE POLICY read_confirmed ON lineage_edge FOR SELECT TO mas_runtime
  USING (app.current_account() IS NOT NULL AND status = 'confirmed'
         AND app.lineage_profiles_visible(teacher_identity_id, student_identity_id));
CREATE POLICY read_own ON lineage_edge FOR SELECT TO mas_runtime
  USING (app.lineage_end(teacher_identity_id, student_identity_id));
CREATE POLICY propose ON lineage_edge FOR INSERT TO mas_runtime
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(proposed_by_identity)
              AND proposed_by = app.current_account());
CREATE POLICY ends_update ON lineage_edge FOR UPDATE TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.lineage_end(teacher_identity_id, student_identity_id))
  WITH CHECK (app.current_tenant() IS NULL
              AND app.lineage_end(teacher_identity_id, student_identity_id)
              AND (closed_by IS NULL OR closed_by = app.current_account()));

-- A source shows wherever its edge shows (the edge policies never read sources).
CREATE POLICY read_with_edge ON lineage_source FOR SELECT TO mas_runtime
  USING (EXISTS (SELECT 1 FROM lineage_edge e WHERE e.id = edge_id));
CREATE POLICY end_insert ON lineage_source FOR INSERT TO mas_runtime
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(added_by_identity)
              AND added_by = app.current_account());
CREATE POLICY adder_delete ON lineage_source FOR DELETE TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(added_by_identity));

-- Audit of lineage actions (global data, no tenant), always for an identity the caller acts for.
CREATE POLICY audit_lineage ON audit_log FOR INSERT TO mas_runtime
  WITH CHECK (actor_account_id = app.current_account() AND app.current_tenant() IS NULL
              AND tenant_id IS NULL AND resource_type = 'martial_identity'
              AND action LIKE 'lineage.%' AND app.may_act_for(resource_id));

GRANT SELECT, INSERT ON lineage_profile, lineage_edge TO mas_runtime;
GRANT UPDATE (display_name, visible, updated_by, updated_at, version) ON lineage_profile TO mas_runtime;
GRANT UPDATE (status, teacher_confirmed_at, student_confirmed_at, closed_by, closed_at, version)
  ON lineage_edge TO mas_runtime;
GRANT SELECT, INSERT, DELETE ON lineage_source TO mas_runtime;
