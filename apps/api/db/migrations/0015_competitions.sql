-- E02-04 part 1 (D03-11): competition results in the training journal.
-- A result is a journal entry of kind 'competition' with one detail row: the event, the division,
-- the placement and the matches, as the subject (or a minor's guardian) typed them. It follows
-- every rule of the journal: private by default, shared per academy and revocably, and verified
-- by teaching staff of an academy it is shared with (journal_validation, same version rule), never
-- by its subject. Evidence is a link and/or the entry's media (D03-07). A result never promotes
-- anyone. Integrations with tournament platforms are not part of V1 (no approved provider).

ALTER TABLE journal_entry DROP CONSTRAINT journal_entry_kind_check;
ALTER TABLE journal_entry ADD CONSTRAINT journal_entry_kind_check
  CHECK (kind IN ('diary', 'sparring', 'competition'));
-- A competition is named by its event, in the detail row.
ALTER TABLE journal_entry DROP CONSTRAINT journal_entry_check;
ALTER TABLE journal_entry ADD CONSTRAINT journal_entry_check
  CHECK (kind IN ('sparring', 'competition') OR title IS NOT NULL OR notes IS NOT NULL);

CREATE TABLE competition_result (
  entry_id uuid PRIMARY KEY REFERENCES journal_entry (id) ON DELETE CASCADE,
  identity_id uuid NOT NULL REFERENCES martial_identity (id),
  event_name text NOT NULL CHECK (length(event_name) BETWEEN 1 AND 120),
  organizer text CHECK (length(organizer) BETWEEN 1 AND 120),
  division text CHECK (length(division) BETWEEN 1 AND 120),
  -- 1 = gold. Null: took part without a placement.
  placement int CHECK (placement BETWEEN 1 AND 999),
  matches_won int NOT NULL DEFAULT 0 CHECK (matches_won BETWEEN 0 AND 30),
  matches_lost int NOT NULL DEFAULT 0 CHECK (matches_lost BETWEEN 0 AND 30),
  -- A public results page the subject points to. Never fetched by the platform.
  evidence_url text CHECK (length(evidence_url) <= 500
                           AND evidence_url ~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[^[:space:]]*)?$')
);
CREATE INDEX competition_result_identity ON competition_result (identity_id);
ALTER TABLE competition_result ENABLE ROW LEVEL SECURITY;
ALTER TABLE competition_result FORCE ROW LEVEL SECURITY;

-- Like rounds: the owner comes from a competition entry the caller can write, and once an
-- academy verified the entry's current version, the detail changes only after the version moves
-- on (the PUT bumps it first). A cascade from a deleted entry finds no entry and passes.
CREATE FUNCTION app.competition_result_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e record;
BEGIN
  SELECT j.identity_id, j.kind, j.version INTO e FROM journal_entry j
   WHERE j.id = CASE WHEN TG_OP = 'DELETE' THEN OLD.entry_id ELSE NEW.entry_id END;
  IF TG_OP = 'DELETE' THEN
    IF FOUND AND EXISTS (SELECT 1 FROM journal_validation v
                          WHERE v.entry_id = OLD.entry_id AND v.entry_version = e.version) THEN
      RAISE EXCEPTION 'verified results change only with a new entry version'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NOT FOUND OR e.kind <> 'competition' THEN
    RAISE EXCEPTION 'a result belongs to a competition entry' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM journal_validation v
              WHERE v.entry_id = NEW.entry_id AND v.entry_version = e.version) THEN
    RAISE EXCEPTION 'verified results change only with a new entry version'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.identity_id := e.identity_id;
  RETURN NEW;
END $$;
CREATE TRIGGER competition_result_guard BEFORE INSERT OR UPDATE OR DELETE ON competition_result
  FOR EACH ROW EXECUTE FUNCTION app.competition_result_guard();

-- At commit, a competition entry that still exists has its detail row.
CREATE FUNCTION app.competition_entry_complete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entry uuid;
BEGIN
  IF TG_TABLE_NAME = 'journal_entry' THEN entry := NEW.id; ELSE entry := OLD.entry_id; END IF;
  IF EXISTS (SELECT 1 FROM journal_entry j WHERE j.id = entry AND j.kind = 'competition')
     AND NOT EXISTS (SELECT 1 FROM competition_result r WHERE r.entry_id = entry) THEN
    RAISE EXCEPTION 'a competition entry needs its result' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER competition_entry_complete AFTER INSERT ON journal_entry
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.kind = 'competition') EXECUTE FUNCTION app.competition_entry_complete();
CREATE CONSTRAINT TRIGGER competition_result_kept AFTER DELETE ON competition_result
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.competition_entry_complete();

-- Verification: a shared sparring or competition entry, at its current version, by someone who
-- is neither its subject nor acting for them. Diary entries are reflections, not facts to verify.
CREATE OR REPLACE FUNCTION app.journal_validation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e record;
BEGIN
  SELECT j.identity_id, j.kind, j.version INTO e FROM journal_entry j WHERE j.id = NEW.entry_id;
  IF NOT FOUND OR e.kind NOT IN ('sparring', 'competition') THEN
    RAISE EXCEPTION 'only a shared sparring or competition entry can be validated'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_share s WHERE s.entry_id = NEW.entry_id
                    AND s.tenant_id = NEW.tenant_id AND s.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'entry not shared with this academy' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.entry_version <> e.version THEN
    RAISE EXCEPTION 'entry changed; validate the current version' USING ERRCODE = 'check_violation';
  END IF;
  IF app.acts_for_anywhere(e.identity_id) OR EXISTS (SELECT 1 FROM martial_identity mi
              WHERE mi.id = e.identity_id AND mi.account_id = NEW.validated_by) THEN
    RAISE EXCEPTION 'nobody validates their own entries' USING ERRCODE = 'check_violation';
  END IF;
  NEW.identity_id := e.identity_id;
  RETURN NEW;
END $$;

CREATE POLICY subject_own ON competition_result TO mas_runtime
  USING (app.current_tenant() IS NULL AND app.may_act_for(identity_id))
  WITH CHECK (app.current_tenant() IS NULL AND app.may_act_for(identity_id));
CREATE POLICY staff_shared_read ON competition_result FOR SELECT TO mas_runtime
  USING (app.journal_shared_here(entry_id));

-- Replaced as a whole by the PUT (delete + insert), like rounds.
GRANT SELECT, INSERT, DELETE ON competition_result TO mas_runtime;
