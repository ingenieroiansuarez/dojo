-- E02-03 part 3 (D03-07): photos, voice and short video on diary and sparring entries.
-- A medium belongs to the entry's subject, not to an academy: its bytes live under the person's
-- own storage space (subjects/<identity>/journal-media/<uuid>), and its row follows the entry's
-- rules: the subject (or a minor's guardian) writes, teaching staff read only while the entry is
-- shared with their academy (and, for a minor, consent is live). Limits decided by Ian on
-- 2026-11-25: photos 5 MB, voice 10 MB, video 25 MB. The API checks the real type and strips
-- photo metadata before writing; the database repeats what it can check.

CREATE TABLE journal_media (
  id uuid PRIMARY KEY,
  entry_id uuid NOT NULL REFERENCES journal_entry (id) ON DELETE CASCADE,
  identity_id uuid NOT NULL REFERENCES martial_identity (id),
  kind text NOT NULL CHECK (kind IN ('photo', 'voice', 'video')),
  content_type text NOT NULL CHECK (content_type IN (
    'image/jpeg', 'image/png', 'image/webp', 'audio/mp4', 'audio/webm', 'audio/ogg',
    'audio/mpeg', 'video/mp4', 'video/webm', 'video/quicktime')),
  byte_size integer NOT NULL CHECK (byte_size > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES account (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (split_part(content_type, '/', 1) = CASE kind WHEN 'photo' THEN 'image'
                                                       WHEN 'voice' THEN 'audio'
                                                       ELSE 'video' END),
  CHECK (byte_size <= CASE kind WHEN 'photo' THEN 5 * 1048576
                                WHEN 'voice' THEN 10 * 1048576
                                ELSE 25 * 1048576 END),
  CHECK (storage_key ~ ('^subjects/' || identity_id::text
                        || '/journal-media/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
);
CREATE INDEX journal_media_entry ON journal_media (entry_id, created_at);
CREATE INDEX journal_media_identity ON journal_media (identity_id);
ALTER TABLE journal_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_media FORCE ROW LEVEL SECURITY;

-- The owner comes from an entry the caller can write. At most 6 media per entry and 200 MB per
-- person (USD 30/month budget). Like rounds, media of an entry change only after its version moves
-- on (the API bumps it first), so an academy's validation never covers media it did not see. A
-- cascade from a deleted entry finds no entry and passes.
CREATE FUNCTION app.journal_media_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e record;
BEGIN
  SELECT j.identity_id, j.version INTO e FROM journal_entry j
   WHERE j.id = CASE WHEN TG_OP = 'DELETE' THEN OLD.entry_id ELSE NEW.entry_id END;
  IF TG_OP = 'DELETE' THEN
    IF FOUND AND EXISTS (SELECT 1 FROM journal_validation v
                          WHERE v.entry_id = OLD.entry_id AND v.entry_version = e.version) THEN
      RAISE EXCEPTION 'validated media change only with a new entry version'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'media belong to a journal entry' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM journal_validation v
              WHERE v.entry_id = NEW.entry_id AND v.entry_version = e.version) THEN
    RAISE EXCEPTION 'validated media change only with a new entry version'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.identity_id := e.identity_id;
  IF (SELECT count(*) FROM journal_media m WHERE m.entry_id = NEW.entry_id) >= 6 THEN
    RAISE EXCEPTION 'at most 6 media per entry' USING ERRCODE = 'check_violation';
  END IF;
  -- One upload at a time per person, so two concurrent uploads to different entries cannot both
  -- pass the quota before either commits (the entry lock only covers one entry).
  PERFORM pg_advisory_xact_lock(hashtextextended('journal_media:' || NEW.identity_id::text, 0));
  IF (SELECT coalesce(sum(m.byte_size), 0) FROM journal_media m
       WHERE m.identity_id = NEW.identity_id) + NEW.byte_size > 200 * 1048576 THEN
    RAISE EXCEPTION 'media quota exceeded' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_media_guard BEFORE INSERT OR DELETE ON journal_media
  FOR EACH ROW EXECUTE FUNCTION app.journal_media_guard();

CREATE POLICY subject_own ON journal_media TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id))
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(identity_id));
CREATE POLICY staff_shared_read ON journal_media FOR SELECT TO mas_runtime
  USING (app.journal_shared_here(entry_id));
CREATE POLICY media_insert_shape ON journal_media AS RESTRICTIVE FOR INSERT TO mas_runtime
  WITH CHECK (created_by = app.current_account());

-- Media are added or removed, never edited.
GRANT SELECT, INSERT, DELETE ON journal_media TO mas_runtime;
