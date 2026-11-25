-- E01-01 (D07-07): onboarding by discipline and experience. Disciplines are a global catalog
-- (BJJ first, more later). Experience is self-declared by the holder or a minor's verified
-- guardian: it is never a rank, never verified, and never promotes anyone (MASTER_SPECIFICATION).

CREATE TABLE discipline (
  code text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,31}$'),
  active boolean NOT NULL DEFAULT true
);
INSERT INTO discipline (code) VALUES ('bjj') ON CONFLICT (code) DO NOTHING;

CREATE TABLE identity_discipline (
  identity_id uuid NOT NULL REFERENCES martial_identity(id) ON DELETE CASCADE,
  discipline_code text NOT NULL REFERENCES discipline(code),
  experience text NOT NULL CHECK (experience IN ('none', 'lt_1y', 'y1_3', 'y3_5', 'gt_5y')),
  -- Only one source exists today; the column keeps a later verified source from being confused
  -- with what a person typed about themselves.
  source text NOT NULL DEFAULT 'self_declared' CHECK (source = 'self_declared'),
  updated_by uuid NOT NULL REFERENCES account(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (identity_id, discipline_code)
);

ALTER TABLE discipline ENABLE ROW LEVEL SECURITY; ALTER TABLE discipline FORCE ROW LEVEL SECURITY;
ALTER TABLE identity_discipline ENABLE ROW LEVEL SECURITY; ALTER TABLE identity_discipline FORCE ROW LEVEL SECURITY;

CREATE POLICY discipline_read ON discipline FOR SELECT TO mas_runtime USING (true);

-- Readable wherever the identity itself is readable (identity_read: the holder, a verified
-- guardian, or staff of a tenant the identity is affiliated with, with consent for minors).
CREATE POLICY identity_discipline_read ON identity_discipline FOR SELECT TO mas_runtime
  USING (identity_id IN (SELECT mi.id FROM martial_identity mi));

-- Written only by the subject side, outside any tenant context. Tenant staff never write it.
CREATE POLICY identity_discipline_subject_insert ON identity_discipline FOR INSERT TO mas_runtime
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(identity_id)
              AND updated_by = app.current_account());
CREATE POLICY identity_discipline_subject_update ON identity_discipline FOR UPDATE TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id))
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(identity_id)
              AND updated_by = app.current_account());
CREATE POLICY identity_discipline_subject_delete ON identity_discipline FOR DELETE TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id));

GRANT SELECT ON discipline TO mas_runtime;
GRANT SELECT, INSERT, DELETE ON identity_discipline TO mas_runtime;
GRANT UPDATE (experience, updated_by, updated_at) ON identity_discipline TO mas_runtime;

-- Audit of profile changes: global data, so no tenant. Only for identities the caller acts for.
CREATE POLICY audit_identity_profile ON audit_log FOR INSERT TO mas_runtime
  WITH CHECK (actor_account_id = app.current_account() AND app.current_tenant() IS NULL
              AND tenant_id IS NULL AND resource_type = 'martial_identity'
              AND action LIKE 'identity_discipline.%' AND app.may_act_for(resource_id));
