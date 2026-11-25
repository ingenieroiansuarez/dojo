-- E02-01 (part 1): class sessions, rotating QR check-in, manual check-in and versioned corrections.
-- US04 (QR rotatorio, cupo y ventana; no duplica asistencia; manual justificado), D03-01 (QR, registro
-- manual y validación del maestro), D06-08 (acceso QR y manual), threat model "QR replay" (nonce,
-- expiración, sesión, idempotencia). Attendance state machine (state_machines.md):
-- pending -> confirmed/rejected; confirmed -> corrected.
--
-- How the rotating QR works: staff in the room keep a screen open that asks the API for a fresh
-- check-in code every few seconds. Each code is 32 random bytes, valid for at most 60 seconds and
-- never after the session ends; only its sha256 is stored. A student presents the code with their
-- own account, outside any tenant context, and policies below match it through app.secret_hash()
-- (same pattern as invitations, 0003). No screen open, no valid code: a QR photographed and sent
-- outside the room stops working within a minute. Presenting the same code twice never creates a
-- second attendance (one active row per session and affiliation).

-- A session's branch must belong to its academy.
ALTER TABLE branch ADD CONSTRAINT branch_tenant_academy_id_key UNIQUE (tenant_id, academy_id, id);

CREATE TABLE class_session (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  academy_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  discipline_code text NOT NULL DEFAULT 'bjj' REFERENCES discipline(code),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  capacity int NOT NULL CHECK (capacity BETWEEN 1 AND 500),
  -- Confirmed attendances, kept by trigger. Lets the check-in path enforce capacity without being
  -- able to read other people's attendance (RLS), and the row lock serializes the last seat.
  seats_taken int NOT NULL DEFAULT 0,
  -- Check-in opens this many minutes before the start and closes at the end (US04 "ventana").
  checkin_opens_minutes int NOT NULL DEFAULT 30 CHECK (checkin_opens_minutes BETWEEN 0 AND 120),
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled')),
  created_by uuid NOT NULL REFERENCES account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '8 hours'),
  CHECK (seats_taken >= 0 AND seats_taken <= capacity),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, academy_id) REFERENCES academy (tenant_id, id),
  FOREIGN KEY (tenant_id, academy_id, branch_id) REFERENCES branch (tenant_id, academy_id, id)
);
CREATE INDEX class_session_tenant_start ON class_session (tenant_id, starts_at);

-- Rotating check-in codes. Short-lived by construction; expired rows are pruned by staff requests.
CREATE TABLE class_session_code (
  code_hash text PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  issued_by uuid NOT NULL REFERENCES account(id),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '60 seconds'),
  FOREIGN KEY (tenant_id, session_id) REFERENCES class_session (tenant_id, id)
);
CREATE INDEX class_session_code_session ON class_session_code (session_id, expires_at);

-- Codes exist only while check-in is open, and never outlive the session. A trigger rather than a
-- policy: a policy here reading class_session would recurse through class_session_by_code.
CREATE FUNCTION app.class_session_code_window() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s record;
BEGIN
  SELECT status, starts_at, ends_at, checkin_opens_minutes INTO s
    FROM class_session WHERE id = NEW.session_id AND tenant_id = NEW.tenant_id;
  IF NOT FOUND OR s.status <> 'scheduled'
     OR now() < s.starts_at - make_interval(mins => s.checkin_opens_minutes)
     OR NEW.expires_at > s.ends_at THEN
    RAISE EXCEPTION 'check-in is not open for this session' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER class_session_code_window BEFORE INSERT ON class_session_code
  FOR EACH ROW EXECUTE FUNCTION app.class_session_code_window();

CREATE TABLE attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  affiliation_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'confirmed', 'rejected', 'corrected')),
  method text NOT NULL CHECK (method IN ('qr', 'manual')),
  -- Closed lists: no free text reaches audit or history (threat model).
  manual_reason text CHECK (manual_reason IN
    ('no_device', 'qr_unavailable', 'late_arrival', 'guardian_request', 'other')),
  recorded_by uuid NOT NULL REFERENCES account(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  corrected_by uuid REFERENCES account(id),
  corrected_at timestamptz,
  correction_reason text CHECK (correction_reason IN
    ('not_present', 'wrong_person', 'wrong_session', 'duplicate', 'other')),
  CHECK ((method = 'manual') = (manual_reason IS NOT NULL)),
  CHECK ((status = 'corrected') =
         (correction_reason IS NOT NULL AND corrected_by IS NOT NULL AND corrected_at IS NOT NULL)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, session_id) REFERENCES class_session (tenant_id, id),
  FOREIGN KEY (tenant_id, affiliation_id) REFERENCES affiliation (tenant_id, id)
);
-- One active attendance per session and student: a replayed code or a retried request finds it.
-- A corrected row frees the slot so staff can record the right one.
CREATE UNIQUE INDEX attendance_one_active ON attendance (tenant_id, session_id, affiliation_id)
  WHERE status IN ('pending', 'confirmed');
CREATE INDEX attendance_affiliation ON attendance (affiliation_id);

-- Every version of an attendance, append-only (state_machines.md: "corrección versionada").
CREATE TABLE attendance_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  attendance_id uuid NOT NULL,
  version int NOT NULL CHECK (version >= 1),
  status text NOT NULL,
  reason text,
  actor_account_id uuid NOT NULL REFERENCES account(id),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (attendance_id, version),
  FOREIGN KEY (tenant_id, attendance_id) REFERENCES attendance (tenant_id, id)
);
CREATE TRIGGER attendance_history_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON attendance_history
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_mutation();

-- State machine and immutable fields.
CREATE FUNCTION app.attendance_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.session_id <> OLD.session_id
     OR NEW.affiliation_id <> OLD.affiliation_id OR NEW.method <> OLD.method
     OR NEW.manual_reason IS DISTINCT FROM OLD.manual_reason OR NEW.recorded_by <> OLD.recorded_by
     OR NEW.recorded_at <> OLD.recorded_at THEN
    RAISE EXCEPTION 'attendance record fields are immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'pending'   AND NEW.status IN ('confirmed', 'rejected'))
    OR (OLD.status = 'confirmed' AND NEW.status = 'corrected')) THEN
    RAISE EXCEPTION 'invalid attendance transition % -> %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'attendance version must increment' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER attendance_transition BEFORE UPDATE ON attendance
  FOR EACH ROW EXECUTE FUNCTION app.attendance_transition();

-- seats_taken follows confirmed attendances; history gets one row per version. Invoker rights: the
-- statements below go through the caller's own policies.
CREATE FUNCTION app.attendance_effects() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was boolean := false;
  now_confirmed boolean := NEW.status = 'confirmed';
BEGIN
  IF TG_OP = 'UPDATE' THEN was := OLD.status = 'confirmed'; END IF;
  IF was <> now_confirmed THEN
    PERFORM set_config('app.seat_sync', 'on', true);
    UPDATE class_session SET seats_taken = seats_taken + CASE WHEN now_confirmed THEN 1 ELSE -1 END
     WHERE id = NEW.session_id AND tenant_id = NEW.tenant_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'session not available' USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM set_config('app.seat_sync', '', true);
  END IF;
  INSERT INTO attendance_history (tenant_id, attendance_id, version, status, reason, actor_account_id)
  VALUES (NEW.tenant_id, NEW.id, NEW.version, NEW.status,
          CASE WHEN NEW.status = 'corrected' THEN NEW.correction_reason ELSE NEW.manual_reason END,
          coalesce(NEW.corrected_by, NEW.recorded_by));
  RETURN NULL;
END $$;
CREATE TRIGGER attendance_effects AFTER INSERT OR UPDATE ON attendance
  FOR EACH ROW EXECUTE FUNCTION app.attendance_effects();

-- seats_taken only moves through the attendance trigger.
CREATE FUNCTION app.class_session_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.seats_taken <> OLD.seats_taken
     AND current_setting('app.seat_sync', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'seats_taken is maintained by attendance' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.academy_id <> OLD.academy_id
     OR NEW.branch_id <> OLD.branch_id OR NEW.created_by <> OLD.created_by THEN
    RAISE EXCEPTION 'class session ownership is immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER class_session_guard BEFORE UPDATE ON class_session
  FOR EACH ROW EXECUTE FUNCTION app.class_session_guard();

-- RLS ----------------------------------------------------------------------------------------
ALTER TABLE class_session ENABLE ROW LEVEL SECURITY;      ALTER TABLE class_session FORCE ROW LEVEL SECURITY;
ALTER TABLE class_session_code ENABLE ROW LEVEL SECURITY; ALTER TABLE class_session_code FORCE ROW LEVEL SECURITY;
ALTER TABLE attendance ENABLE ROW LEVEL SECURITY;         ALTER TABLE attendance FORCE ROW LEVEL SECURITY;
ALTER TABLE attendance_history ENABLE ROW LEVEL SECURITY; ALTER TABLE attendance_history FORCE ROW LEVEL SECURITY;

-- Staff work inside their tenant (roles checked by the API).
CREATE POLICY tenant_scope ON class_session TO mas_runtime
  USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());
CREATE POLICY tenant_scope ON class_session_code TO mas_runtime
  USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());
CREATE POLICY tenant_scope ON attendance TO mas_runtime
  USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());

-- Whoever presents a live code sees that code and its session, and may take one seat in it.
CREATE POLICY by_secret_read ON class_session_code FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND code_hash = app.secret_hash() AND expires_at > now());
CREATE POLICY class_session_by_code ON class_session FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND id IN (SELECT k.session_id FROM class_session_code k));
CREATE POLICY class_session_seat_by_code ON class_session FOR UPDATE TO mas_runtime
  USING (app.current_tenant() IS NULL AND id IN (SELECT k.session_id FROM class_session_code k))
  WITH CHECK (app.current_tenant() IS NULL AND id IN (SELECT k.session_id FROM class_session_code k));
-- The attendance passport: the holder (or a minor's guardian) sees the sessions they attended.
CREATE POLICY class_session_attended ON class_session FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND id IN (SELECT a.session_id FROM attendance a));

-- Attendance seen from the subject side: own rows and those of minors one is the guardian of
-- (affiliation_own already limits affiliations to identities the caller may act for).
CREATE POLICY attendance_own ON attendance FOR SELECT TO mas_runtime
  USING (app.current_tenant() IS NULL AND affiliation_id IN (SELECT af.id FROM affiliation af));
-- QR check-in: a live code for this very session, by the holder or a minor's verified guardian.
CREATE POLICY attendance_checkin ON attendance FOR INSERT TO mas_runtime
  WITH CHECK (app.current_tenant() IS NULL AND method = 'qr'
              AND affiliation_id IN (SELECT af.id FROM affiliation af WHERE app.may_act_for(af.identity_id))
              AND EXISTS (SELECT 1 FROM class_session_code k
                           WHERE k.session_id = attendance.session_id
                             AND k.tenant_id = attendance.tenant_id));
-- Whatever the path, a new attendance is confirmed, first version, by the caller, for an approved
-- affiliation of the session's own academy.
CREATE POLICY attendance_insert_shape ON attendance AS RESTRICTIVE FOR INSERT TO mas_runtime
  WITH CHECK (status = 'confirmed' AND version = 1 AND recorded_by = app.current_account()
              AND corrected_by IS NULL AND corrected_at IS NULL AND correction_reason IS NULL
              AND EXISTS (SELECT 1 FROM affiliation af
                           WHERE af.id = attendance.affiliation_id
                             AND af.tenant_id = attendance.tenant_id AND af.status = 'approved'));
-- Minors: without a live guardian consent for this tenant there is no attendance to read or write,
-- for staff or anyone else (decision 2026-11-25: consent blocks the academy).
CREATE POLICY attendance_minor_consent ON attendance AS RESTRICTIVE TO mas_runtime
  USING (EXISTS (SELECT 1 FROM affiliation af
                  WHERE af.id = attendance.affiliation_id
                    AND (NOT af.subject_is_minor
                         OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation'))))
  WITH CHECK (EXISTS (SELECT 1 FROM affiliation af
                       WHERE af.id = attendance.affiliation_id
                         AND (NOT af.subject_is_minor
                              OR app.has_consent(af.identity_id, af.tenant_id, 'minor_tenant_participation'))));

-- History is visible wherever its attendance is, and written by the attendance trigger.
CREATE POLICY attendance_history_read ON attendance_history FOR SELECT TO mas_runtime
  USING (attendance_id IN (SELECT a.id FROM attendance a));
CREATE POLICY attendance_history_write ON attendance_history FOR INSERT TO mas_runtime
  WITH CHECK (actor_account_id = app.current_account()
              AND attendance_id IN (SELECT a.id FROM attendance a));

-- Audit and event of a QR check-in, written outside the tenant context, for the code's tenant only.
CREATE POLICY audit_checkin ON audit_log FOR INSERT TO mas_runtime
  WITH CHECK (actor_account_id = app.current_account() AND app.current_tenant() IS NULL
              AND action = 'attendance.confirmed' AND resource_type = 'attendance'
              AND tenant_id IN (SELECT k.tenant_id FROM class_session_code k));
CREATE POLICY outbox_checkin ON outbox FOR INSERT TO mas_runtime
  WITH CHECK (app.current_tenant() IS NULL AND event_type = 'attendance.confirmed'
              AND tenant_id IN (SELECT k.tenant_id FROM class_session_code k));

GRANT SELECT, INSERT ON class_session, attendance TO mas_runtime;
GRANT UPDATE (seats_taken) ON class_session TO mas_runtime;
GRANT SELECT, INSERT, DELETE ON class_session_code TO mas_runtime;
GRANT UPDATE (status, version, corrected_by, corrected_at, correction_reason) ON attendance TO mas_runtime;
GRANT SELECT, INSERT ON attendance_history TO mas_runtime;
