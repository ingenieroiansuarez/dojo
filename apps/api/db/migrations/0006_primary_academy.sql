-- E01-01 (part 3): the holder (or a minor's verified guardian) chooses one primary academy among
-- the identity's approved affiliations (D02-08). The global one_primary_affiliation index (0001)
-- keeps it unique; only the subject side writes it, so tenant staff never probe that index.

-- Subject-side update of their own affiliations, outside any tenant context.
CREATE POLICY affiliation_subject_primary ON affiliation FOR UPDATE TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id))
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(identity_id));

-- Who may change what. Staff (tenant context) decide status but never the primary flag; the
-- subject side changes only the primary flag, and only on approved affiliations.
CREATE FUNCTION app.affiliation_actor_fields() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Maintenance and seed run as the owner (superuser locally); every API session is a member of
  -- mas_runtime. pg_has_role is true for superusers, hence the explicit rolsuper test.
  IF (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
     OR NOT pg_has_role(current_user, 'mas_runtime', 'MEMBER') THEN
    RETURN NEW;
  END IF;
  IF app.current_tenant() IS NOT NULL THEN
    IF NEW.is_primary IS DISTINCT FROM OLD.is_primary THEN
      RAISE EXCEPTION 'only the holder chooses the primary academy' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    IF NEW.status IS DISTINCT FROM OLD.status OR NEW.decided_by IS DISTINCT FROM OLD.decided_by
       OR NEW.decided_at IS DISTINCT FROM OLD.decided_at THEN
      RAISE EXCEPTION 'affiliation decisions belong to the academy' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.is_primary AND OLD.status <> 'approved' THEN
      RAISE EXCEPTION 'only an approved affiliation can be primary' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER affiliation_actor_fields BEFORE UPDATE ON affiliation
  FOR EACH ROW EXECUTE FUNCTION app.affiliation_actor_fields();

-- Leaving an academy also drops its primary flag. Triggers fire in name order, so
-- affiliation_actor_fields has already compared is_primary before this one clears it.
CREATE FUNCTION app.affiliation_primary_needs_approved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'approved' THEN NEW.is_primary := false; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER affiliation_primary_needs_approved BEFORE UPDATE OF status ON affiliation
  FOR EACH ROW EXECUTE FUNCTION app.affiliation_primary_needs_approved();

GRANT UPDATE (is_primary) ON affiliation TO mas_runtime;

-- The consent check on approval is a staff rule. The subject side cannot change status (trigger
-- above), so it must not be blocked from moving its primary flag off or onto a minor's approved
-- affiliation whose consent has since ended.
DROP POLICY affiliation_minor_approval ON affiliation;
CREATE POLICY affiliation_minor_approval ON affiliation AS RESTRICTIVE FOR UPDATE TO mas_runtime
  USING (true)
  WITH CHECK (app.current_tenant() IS NULL OR status <> 'approved' OR NOT subject_is_minor
              OR app.has_consent(identity_id, tenant_id, 'minor_tenant_participation'));

-- Audit of subject-side changes to the identity's own affiliations (outside a tenant context).
DROP POLICY audit_outside_tenant ON audit_log;
CREATE POLICY audit_outside_tenant ON audit_log FOR INSERT TO mas_runtime
  WITH CHECK (actor_account_id = app.current_account() AND app.current_tenant() IS NULL AND (
    tenant_id IN (SELECT i.tenant_id FROM academy_invitation i WHERE i.token_hash = app.secret_hash())
    OR tenant_id IN (SELECT g.tenant_id FROM guardian_link g WHERE g.code_hash = app.secret_hash())
    OR tenant_id IN (SELECT g.tenant_id FROM guardian_link g WHERE g.guardian_account_id = app.current_account())
    OR tenant_id IN (SELECT c.tenant_id FROM consent c
                      WHERE c.granted_by = app.current_account() OR c.revoked_by = app.current_account())
    -- affiliation_own: only affiliations of identities the caller may act for are visible here.
    OR tenant_id IN (SELECT af.tenant_id FROM affiliation af)));
