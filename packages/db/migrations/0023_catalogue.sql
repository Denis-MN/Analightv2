-- 0023 The lab's catalogue (P1-04a). REQ-CAT-01 to 05, REQ-LAB-02, REQ-LAB-03,
-- D-23, D-47, D-64, D-105. Runs as labflow_owner. Forward only.
--
-- Nothing here is ever deleted (D-23). A test is made inactive. Ranges, package
-- members and prices are replaced: the old row stays, with when it ended.

-- 1. Categories and subcategories (REQ-CAT-03) ------------------------------------------
CREATE TABLE app.test_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  name text NOT NULL,
  -- Also the order of sections on reports.
  sort_order integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT test_categories_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT test_categories_name CHECK (length(name) BETWEEN 1 AND 60)
);
SELECT platform.apply_tenant_rls('app.test_categories');
CREATE UNIQUE INDEX test_categories_name_key ON app.test_categories (tenant_id, lower(name));

CREATE TABLE app.test_subcategories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  category_id uuid NOT NULL,
  name text NOT NULL,
  sort_order integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT test_subcategories_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT test_subcategories_category_fk FOREIGN KEY (tenant_id, category_id)
    REFERENCES app.test_categories (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT test_subcategories_name CHECK (length(name) BETWEEN 1 AND 60)
);
SELECT platform.apply_tenant_rls('app.test_subcategories');
CREATE UNIQUE INDEX test_subcategories_name_key ON app.test_subcategories (tenant_id, lower(name));
CREATE INDEX test_subcategories_category ON app.test_subcategories (tenant_id, category_id);

-- 2. Tests and packages (REQ-CAT-01) ----------------------------------------------------
CREATE TABLE app.catalog_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  -- What is typed at the bench (REQ-LAB-02), or a package of tests.
  kind text NOT NULL,
  category_id uuid NOT NULL,
  subcategory_id uuid,
  unit text,
  -- Filled in when the test is ordered (D-105). A package has none: its tests do.
  specimen text,
  explanation text,
  turnaround_hours integer,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- An inactive test can't be ordered. Orders keep it (REQ-CAT-04).
  deactivated_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT catalog_items_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT catalog_items_category_fk FOREIGN KEY (tenant_id, category_id)
    REFERENCES app.test_categories (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT catalog_items_subcategory_fk FOREIGN KEY (tenant_id, subcategory_id)
    REFERENCES app.test_subcategories (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT catalog_items_kind CHECK (kind IN ('number', 'binary', 'text', 'package')),
  CONSTRAINT catalog_items_code CHECK (length(code) BETWEEN 1 AND 20),
  CONSTRAINT catalog_items_name CHECK (length(name) BETWEEN 1 AND 120),
  CONSTRAINT catalog_items_unit CHECK (
    unit IS NULL OR (kind = 'number' AND length(unit) BETWEEN 1 AND 30)),
  CONSTRAINT catalog_items_specimen CHECK (
    specimen IS NULL OR (kind <> 'package' AND length(specimen) BETWEEN 1 AND 60)),
  CONSTRAINT catalog_items_explanation CHECK (length(explanation) BETWEEN 1 AND 2000),
  CONSTRAINT catalog_items_turnaround CHECK (turnaround_hours BETWEEN 1 AND 2160)
);
SELECT platform.apply_tenant_rls('app.catalog_items');
CREATE UNIQUE INDEX catalog_items_code_key ON app.catalog_items (tenant_id, upper(code));
CREATE INDEX catalog_items_category ON app.catalog_items (tenant_id, category_id);

-- A test never turns into a package, or back: orders of the two work differently.
-- A subcategory is always one of the test's own category.
CREATE FUNCTION app.tg_catalog_item_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.id <> OLD.id OR (NEW.kind = 'package') <> (OLD.kind = 'package')) THEN
    RAISE EXCEPTION 'a test stays a test, a package stays a package' USING ERRCODE = '23514',
      CONSTRAINT = 'catalog_items_package_fixed';
  END IF;
  IF EXISTS (SELECT 1 FROM app.test_subcategories s
              WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.subcategory_id
                AND s.category_id <> NEW.category_id) THEN
    RAISE EXCEPTION 'a subcategory of another category' USING ERRCODE = '23514',
      CONSTRAINT = 'catalog_items_subcategory_fits';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER catalog_item_rules AFTER INSERT OR UPDATE ON app.catalog_items
  FOR EACH ROW EXECUTE FUNCTION app.tg_catalog_item_rules();

-- 3. The tests in a package -----------------------------------------------------------------
CREATE TABLE app.panel_components (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  panel_id uuid NOT NULL,
  component_id uuid NOT NULL,
  sort_order integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- null: in the package now.
  ended_at timestamptz,
  CONSTRAINT panel_components_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT panel_components_panel_fk FOREIGN KEY (tenant_id, panel_id)
    REFERENCES app.catalog_items (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT panel_components_component_fk FOREIGN KEY (tenant_id, component_id)
    REFERENCES app.catalog_items (tenant_id, id) ON DELETE RESTRICT
);
SELECT platform.apply_tenant_rls('app.panel_components');
CREATE UNIQUE INDEX panel_components_now
  ON app.panel_components (tenant_id, panel_id, component_id) WHERE ended_at IS NULL;
CREATE INDEX panel_components_component
  ON app.panel_components (tenant_id, component_id) WHERE ended_at IS NULL;

CREATE FUNCTION app.tg_panel_component_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  -- So a package is never in a package, itself included.
  IF EXISTS (SELECT 1 FROM app.catalog_items i
              WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.component_id
                AND i.kind = 'package') THEN
    RAISE EXCEPTION 'a package holds tests only' USING ERRCODE = '23514',
      CONSTRAINT = 'panel_components_tests_only';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER panel_component_rules AFTER INSERT ON app.panel_components
  FOR EACH ROW EXECUTE FUNCTION app.tg_panel_component_rules();

-- 4. Reference ranges by sex and age (REQ-CAT-02, REQ-LAB-03) -------------------------------
CREATE TABLE app.reference_ranges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  catalog_item_id uuid NOT NULL,
  -- null: everyone. Also what a patient recorded as "Other" gets (D-64).
  sex text,
  -- Whole months. From this age, up to but not including the other. null: no end.
  from_months integer NOT NULL,
  to_months integer,
  low numeric(18, 6),
  high numeric(18, 6),
  -- Beyond these a value is critical.
  very_low numeric(18, 6),
  very_high numeric(18, 6),
  -- How many decimals the lab typed, so 4.0 is shown as 4.0.
  decimals smallint NOT NULL,
  sort_order integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  CONSTRAINT reference_ranges_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT reference_ranges_item_fk FOREIGN KEY (tenant_id, catalog_item_id)
    REFERENCES app.catalog_items (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT reference_ranges_sex CHECK (sex IN ('female', 'male')),
  CONSTRAINT reference_ranges_age CHECK (
    from_months BETWEEN 0 AND 1560 AND (to_months IS NULL OR to_months BETWEEN from_months + 1 AND 1560)),
  CONSTRAINT reference_ranges_some CHECK (low IS NOT NULL OR high IS NOT NULL),
  CONSTRAINT reference_ranges_decimals CHECK (decimals BETWEEN 0 AND 6),
  -- Each limit against every one that must be above it, because any can be missing.
  CONSTRAINT reference_ranges_order CHECK (
    coalesce(low < high, true) AND coalesce(very_low <= low, true)
    AND coalesce(high <= very_high, true) AND coalesce(very_low < high, true)
    AND coalesce(low < very_high, true) AND coalesce(very_low < very_high, true))
);
SELECT platform.apply_tenant_rls('app.reference_ranges');
CREATE INDEX reference_ranges_now
  ON app.reference_ranges (tenant_id, catalog_item_id) WHERE ended_at IS NULL;

CREATE FUNCTION app.tg_reference_range_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  -- One at a time for each test, so two saves can't each miss the other's.
  PERFORM 1 FROM app.catalog_items i
    WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.catalog_item_id FOR NO KEY UPDATE;
  IF EXISTS (SELECT 1 FROM app.reference_ranges r
              WHERE r.tenant_id = NEW.tenant_id AND r.catalog_item_id = NEW.catalog_item_id
                AND r.id <> NEW.id AND r.ended_at IS NULL AND r.sex IS NOT DISTINCT FROM NEW.sex
                AND r.from_months < coalesce(NEW.to_months, 2147483647)
                AND NEW.from_months < coalesce(r.to_months, 2147483647)) THEN
    RAISE EXCEPTION 'two ranges for one age' USING ERRCODE = '23514',
      CONSTRAINT = 'reference_ranges_overlap';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER reference_range_rules AFTER INSERT ON app.reference_ranges
  FOR EACH ROW EXECUTE FUNCTION app.tg_reference_range_rules();

-- Ranges and package members never change. They end, once.
CREATE FUNCTION app.tg_only_ends() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL
     OR to_jsonb(NEW) - 'ended_at' <> to_jsonb(OLD) - 'ended_at' THEN
    RAISE EXCEPTION 'this row can only end, once' USING ERRCODE = '23514',
      CONSTRAINT = 'catalogue_history_fixed';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER reference_range_ends AFTER UPDATE ON app.reference_ranges
  FOR EACH ROW EXECUTE FUNCTION app.tg_only_ends();
CREATE TRIGGER panel_component_ends AFTER UPDATE ON app.panel_components
  FOR EACH ROW EXECUTE FUNCTION app.tg_only_ends();

-- 5. Prices ---------------------------------------------------------------------------------
-- Every price a test ever had, with who set it. The one with the highest number
-- counts. null: no price, so it can't be ordered. 0 is a price.
CREATE TABLE app.catalog_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  catalog_item_id uuid NOT NULL,
  number integer NOT NULL,
  amount numeric(12, 2),
  set_by uuid NOT NULL,
  set_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT catalog_prices_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT catalog_prices_number_key UNIQUE (tenant_id, catalog_item_id, number),
  CONSTRAINT catalog_prices_item_fk FOREIGN KEY (tenant_id, catalog_item_id)
    REFERENCES app.catalog_items (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT catalog_prices_number CHECK (number > 0),
  CONSTRAINT catalog_prices_amount CHECK (amount >= 0)
);
SELECT platform.apply_tenant_rls('app.catalog_prices');
REVOKE UPDATE ON app.catalog_prices FROM labflow_app;

REVOKE ALL ON FUNCTION app.tg_catalog_item_rules(), app.tg_panel_component_rules(),
  app.tg_reference_range_rules(), app.tg_only_ends() FROM PUBLIC;
