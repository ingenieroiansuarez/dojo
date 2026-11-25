-- E02-03 (part 2): Gi/No-Gi on classes, for history and metrics by modality (D03-16).
-- A class is taught either in the gi or without it; existing classes were all gi (the demo seed
-- and every class created so far). The subject's history and metrics read only what RLS already
-- lets them see: their attendance (attendance_own), the sessions they attended
-- (class_session_attended), approved graduations and their own journal. No new policy is needed.
ALTER TABLE class_session
  ADD COLUMN modality text NOT NULL DEFAULT 'gi' CHECK (modality IN ('gi', 'nogi'));
CREATE INDEX journal_entry_identity_modality ON journal_entry (identity_id, modality, occurred_on);
