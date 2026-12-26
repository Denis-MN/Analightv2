-- 0012 Platform owners (P1-01d). REQ-ACC-20, D-65. Runs as labflow_owner.
-- Forward only.
--
-- The first two platform owners are made once, by a command that signs in as
-- labflow_owner. Everything here is in the platform schema, where labflow_app
-- and labflow_jobs have no rights at all, so no request and no job can make an
-- owner. Being an owner gives no power yet: nothing reads this table until the
-- platform tools exist. Those tools add the "two owners approve a third" path.

CREATE TABLE platform.owners (
  user_id uuid PRIMARY KEY REFERENCES identity.users (id),
  added_at timestamptz NOT NULL DEFAULT now()
);

-- One row at most, for ever. It stays when an owner is removed later, so the
-- command can't be used a second time to get owners back.
CREATE TABLE platform.owner_setup (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  first_owner uuid NOT NULL REFERENCES identity.users (id),
  second_owner uuid NOT NULL REFERENCES identity.users (id),
  run_by text NOT NULL,
  done_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT owner_setup_two_people CHECK (first_owner <> second_owner),
  CONSTRAINT owner_setup_run_by CHECK (length(btrim(run_by)) BETWEEN 1 AND 200)
);

CREATE FUNCTION platform.tg_owner_setup_final() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  RAISE EXCEPTION 'the owner setup record is final (%)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER owner_setup_final BEFORE UPDATE OR DELETE ON platform.owner_setup
  FOR EACH ROW EXECUTE FUNCTION platform.tg_owner_setup_final();
CREATE TRIGGER owner_setup_no_truncate BEFORE TRUNCATE ON platform.owner_setup
  FOR EACH STATEMENT EXECUTE FUNCTION platform.tg_owner_setup_final();

-- Both owners, the record and two sign-in events, or nothing. The events join
-- the platform-wide hash chain, which is anchored every night. Who ran it is in
-- the event too, so the hash covers it.
CREATE FUNCTION platform.set_up_first_owners(p_first uuid, p_second uuid, p_run_by text)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
DECLARE
  person uuid;
BEGIN
  INSERT INTO platform.owner_setup (first_owner, second_owner, run_by)
    VALUES (p_first, p_second, p_run_by);
  FOREACH person IN ARRAY ARRAY[p_first, p_second] LOOP
    INSERT INTO platform.owners (user_id) VALUES (person);
    PERFORM identity.record_event(person, 'auth.platform_owner_added', NULL, NULL,
                                  'owner setup command, run by ' || p_run_by);
  END LOOP;
END
$$;
REVOKE ALL ON TABLE platform.owners, platform.owner_setup FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.set_up_first_owners(uuid, uuid, text),
  platform.tg_owner_setup_final() FROM PUBLIC;
