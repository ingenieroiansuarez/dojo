-- E02-01 (part 2): curricula and class planning. D03-02 (currículo universal y propio de academia),
-- D03-13 (planificador de currículo y sesiones). Domain: Curriculum and CurriculumUnit are owned by
-- the tenant (domain.md); a universal curriculum is global content with no tenant (ontology.md).
--
-- How it works: a curriculum is an ordered list of units; a unit has a title, objectives and the
-- techniques it covers, referenced by their ids in @mas/knowledge-content (T001...). A curriculum
-- is edited only while it is a draft; publishing freezes it, so a class plan always points at
-- content that no longer changes. To change a published curriculum, an academy copies it into a
-- new draft (based_on) and publishes that. Universal curricula are read-only for academies and are
-- adopted the same way, by copy. Nobody writes universal curricula through the API yet (they come
-- from the synthetic seed); the editor role that will review them is later work (E03).

CREATE TABLE curriculum (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL tenant and academy: universal curriculum.
  tenant_id uuid,
  academy_id uuid,
  discipline_code text NOT NULL DEFAULT 'bjj' REFERENCES discipline(code),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description text CHECK (length(description) <= 1000),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  based_on uuid REFERENCES curriculum(id),
  is_synthetic boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  version int NOT NULL DEFAULT 1,
  CHECK ((tenant_id IS NULL) = (academy_id IS NULL)),
  -- An academy's curriculum always has an author; universal seed content may not.
  CHECK (tenant_id IS NULL OR created_by IS NOT NULL),
  CHECK ((status = 'draft') = (published_at IS NULL)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, academy_id) REFERENCES academy (tenant_id, id)
);
CREATE INDEX curriculum_tenant ON curriculum (tenant_id, status);

CREATE TABLE curriculum_unit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Copied from the curriculum by trigger; lets a class session reference a unit of its own tenant.
  tenant_id uuid,
  curriculum_id uuid NOT NULL REFERENCES curriculum(id),
  position int NOT NULL CHECK (position BETWEEN 1 AND 200),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  objectives text CHECK (length(objectives) <= 1000),
  technique_refs text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(technique_refs) <= 30
           AND array_to_string(technique_refs, ',') ~ '^(T[0-9]{3,4}(,T[0-9]{3,4})*)?$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (curriculum_id, position),
  UNIQUE (tenant_id, id)
);

-- Units change only while their curriculum is a draft, and always carry its tenant. A trigger rather
-- than a policy keeps curriculum and unit policies free of cycles.
CREATE FUNCTION app.curriculum_unit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cur record;
BEGIN
  SELECT tenant_id, status INTO cur FROM curriculum
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.curriculum_id ELSE NEW.curriculum_id END;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'curriculum not found' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF cur.status <> 'draft' THEN
    RAISE EXCEPTION 'curriculum is not a draft' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND NEW.curriculum_id <> OLD.curriculum_id THEN
    RAISE EXCEPTION 'unit curriculum is immutable' USING ERRCODE = 'check_violation';
  END IF;
  NEW.tenant_id := cur.tenant_id;
  RETURN NEW;
END $$;
CREATE TRIGGER curriculum_unit_guard BEFORE INSERT OR UPDATE OR DELETE ON curriculum_unit
  FOR EACH ROW EXECUTE FUNCTION app.curriculum_unit_guard();

-- Lifecycle draft -> published -> archived; ownership fixed; content fixed once published.
CREATE FUNCTION app.curriculum_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.academy_id IS DISTINCT FROM OLD.academy_id
     OR NEW.based_on IS DISTINCT FROM OLD.based_on OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.is_synthetic <> OLD.is_synthetic OR NEW.discipline_code <> OLD.discipline_code THEN
    RAISE EXCEPTION 'curriculum ownership is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'draft' AND (NEW.title <> OLD.title
                                OR NEW.description IS DISTINCT FROM OLD.description) THEN
    RAISE EXCEPTION 'a published curriculum is not edited; copy it into a new draft'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT ((OLD.status = 'draft' AND NEW.status = 'published')
            OR (OLD.status = 'published' AND NEW.status = 'archived')) THEN
      RAISE EXCEPTION 'curriculum transition % -> % not allowed', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'published'
       AND NOT EXISTS (SELECT 1 FROM curriculum_unit u WHERE u.curriculum_id = NEW.id) THEN
      RAISE EXCEPTION 'a curriculum needs at least one unit to be published'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER curriculum_transition BEFORE UPDATE ON curriculum
  FOR EACH ROW EXECUTE FUNCTION app.curriculum_transition();

-- A class session may be planned on a unit of a published curriculum of its own academy.
ALTER TABLE class_session ADD COLUMN curriculum_unit_id uuid;
ALTER TABLE class_session ADD CONSTRAINT class_session_curriculum_unit_fk
  FOREIGN KEY (tenant_id, curriculum_unit_id) REFERENCES curriculum_unit (tenant_id, id);

CREATE FUNCTION app.class_session_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.curriculum_unit_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.curriculum_unit_id IS DISTINCT FROM OLD.curriculum_unit_id)
     AND NOT EXISTS (SELECT 1 FROM curriculum_unit u JOIN curriculum c ON c.id = u.curriculum_id
                      WHERE u.id = NEW.curriculum_unit_id AND c.tenant_id = NEW.tenant_id
                        AND c.academy_id = NEW.academy_id AND c.status = 'published') THEN
    RAISE EXCEPTION 'a class is planned on a unit of a published curriculum of its academy'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER class_session_plan BEFORE INSERT OR UPDATE OF curriculum_unit_id ON class_session
  FOR EACH ROW EXECUTE FUNCTION app.class_session_plan();

-- RLS ----------------------------------------------------------------------------------------
ALTER TABLE curriculum ENABLE ROW LEVEL SECURITY;      ALTER TABLE curriculum FORCE ROW LEVEL SECURITY;
ALTER TABLE curriculum_unit ENABLE ROW LEVEL SECURITY; ALTER TABLE curriculum_unit FORCE ROW LEVEL SECURITY;

-- Staff read and write their tenant's curricula (roles checked by the API).
CREATE POLICY tenant_scope ON curriculum TO mas_runtime
  USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());
-- Published universal curricula are global content, readable by any signed-in caller. Drafts and
-- archived universal curricula stay with the editors (none through the API yet).
CREATE POLICY universal_read ON curriculum FOR SELECT TO mas_runtime
  USING (tenant_id IS NULL AND status = 'published');

-- Units are visible wherever their curriculum is; written only inside the tenant.
CREATE POLICY unit_read ON curriculum_unit FOR SELECT TO mas_runtime
  USING (curriculum_id IN (SELECT c.id FROM curriculum c));
CREATE POLICY unit_write ON curriculum_unit FOR INSERT TO mas_runtime
  WITH CHECK (tenant_id = app.current_tenant());
CREATE POLICY unit_delete ON curriculum_unit FOR DELETE TO mas_runtime
  USING (tenant_id = app.current_tenant());

GRANT SELECT, INSERT ON curriculum TO mas_runtime;
GRANT UPDATE (title, description, status, published_at, version) ON curriculum TO mas_runtime;
GRANT SELECT, INSERT, DELETE ON curriculum_unit TO mas_runtime;
GRANT UPDATE (curriculum_unit_id) ON class_session TO mas_runtime;
