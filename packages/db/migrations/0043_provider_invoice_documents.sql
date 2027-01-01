-- 0043 Provider invoice PDFs (P1-13d). REQ-PRV-05, REQ-FIN-08, REQ-ACC-23, D-02, D-59.
-- Runs as labflow_owner. Forward only.
--
-- The same documents as a patient invoice's (0038): what it said at that moment, written by
-- the database, with a file the worker adds once. Now also of a provider invoice.

ALTER TABLE app.invoice_documents
  ALTER COLUMN invoice_id DROP NOT NULL,
  ADD COLUMN provider_invoice_id uuid,
  ADD CONSTRAINT invoice_documents_provider_invoice_fk
    FOREIGN KEY (tenant_id, provider_invoice_id)
    REFERENCES app.provider_invoices (tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT invoice_documents_provider_number_key
    UNIQUE (tenant_id, provider_invoice_id, number),
  ADD CONSTRAINT invoice_documents_of_something
    CHECK (invoice_id IS NOT NULL OR provider_invoice_id IS NOT NULL);

-- 1. What a provider invoice says now ----------------------------------------------------------
-- Patients, test names and prices. Never a result (REQ-ACC-23), and no staff names. Everything
-- but 'generated' is the same until something on it, the provider, the lab or the day changes.
CREATE FUNCTION app.provider_invoice_snapshot(p_id uuid) RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path = pg_catalog
  AS $$
  SELECT jsonb_build_object(
    'for', 'provider',
    'lab', jsonb_build_object(
      'name', lab.name, 'address', lab.address, 'city', lab.city, 'poBox', lab.po_box,
      'phone', lab.phone, 'email', lab.email, 'logoFileId', b.logo_file_id,
      'header', b.report_header, 'footer', b.invoice_footer),
    'number', n.invoice_number,
    'status', s.status,
    'date', to_char(n.issue_date, 'FMDD Mon YYYY'),
    'due', to_char(n.due_date, 'FMDD Mon YYYY'),
    'overdueSince', CASE WHEN s.status = 'overdue' THEN to_char(n.due_date + 1, 'FMDD Mon YYYY') END,
    'from', i.first, 'to', i.last,
    'provider', jsonb_build_object(
      'name', r.name, 'kind', r.kind, 'contact', r.contact_name, 'email', r.billing_email,
      'address', r.address),
    'visits', i.visits,
    'total', n.total::text,
    'paid', n.amount_paid::text,
    'balance', (n.total - n.amount_paid)::text,
    'payments', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'date', to_char(y.paid_on, 'FMDD Mon YYYY'), 'method', y.method,
               'reference', y.reference, 'amount', y.amount::text, 'voided', y.void_reason)
               ORDER BY y.paid_on, y.recorded_at, y.id), '[]')
        FROM app.payments y
       WHERE y.tenant_id = n.tenant_id AND y.provider_invoice_id = n.id),
    -- The lab's own (REQ-SET-03), with this invoice's number where a patient's would be.
    'howToPay', CASE WHEN w.id IS NOT NULL THEN jsonb_build_object(
      'mpesa', CASE WHEN w.mpesa_kind <> 'none' THEN jsonb_build_object(
        'kind', w.mpesa_kind, 'number', w.mpesa_number,
        'account', CASE WHEN w.mpesa_reference IN ('invoice_number', 'patient_id')
          THEN n.invoice_number ELSE w.mpesa_account END) END,
      'bank', CASE WHEN w.bank_name IS NOT NULL THEN jsonb_build_object(
        'name', w.bank_name, 'branch', w.bank_branch, 'accountName', w.bank_account_name,
        'accountNumber', w.bank_account_number) END) END,
    'cancelled', CASE WHEN n.cancelled_at IS NOT NULL THEN jsonb_build_object(
      'date', to_char(n.cancelled_at AT TIME ZONE lab.timezone, 'FMDD Mon YYYY'),
      'reason', n.cancel_reason) END,
    'generated', to_char(now() AT TIME ZONE lab.timezone, 'FMDD Mon YYYY, HH24:MI'))
    FROM app.provider_invoices n
    JOIN app.tenants lab ON lab.id = n.tenant_id
    JOIN app.providers r ON r.tenant_id = n.tenant_id AND r.id = n.provider_id
    CROSS JOIN LATERAL (
      SELECT app.provider_invoice_status(n, app.lab_today(n.tenant_id)) AS status) s
    CROSS JOIN LATERAL (
      SELECT to_char(min(o.issue_date), 'FMDD Mon YYYY') AS first,
             to_char(max(o.issue_date), 'FMDD Mon YYYY') AS last,
             coalesce(jsonb_agg(jsonb_build_object(
               'date', to_char(o.issue_date, 'FMDD Mon YYYY'), 'invoice', o.invoice_number,
               'patient', p.full_name, 'patientNumber', p.patient_number,
               'memberNumber', v.provider_member_number,
               'tests', (
                 SELECT coalesce(jsonb_agg(jsonb_build_object(
                          'name', l.description, 'code', l.code,
                          'listPrice', l.list_price::text, 'price', l.price::text)
                          ORDER BY l.sort_order, l.id), '[]')
                   FROM app.invoice_lines l
                   JOIN app.orders d ON d.tenant_id = l.tenant_id AND d.id = l.order_id
                  WHERE l.tenant_id = o.tenant_id AND l.invoice_id = o.id
                    AND d.cancelled_at IS NULL),
               'discount', o.discount::text,
               'total', t.amount::text)
               ORDER BY o.issue_date, o.created_at, o.id), '[]') AS visits
        FROM app.provider_invoice_items t
        JOIN app.invoices o ON o.tenant_id = t.tenant_id AND o.id = t.invoice_id
        JOIN app.visits v ON v.tenant_id = o.tenant_id AND v.id = o.visit_id
        JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id
       WHERE t.tenant_id = n.tenant_id AND t.provider_invoice_id = n.id) i
    LEFT JOIN app.lab_branding_settings b ON b.tenant_id = n.tenant_id
    LEFT JOIN app.lab_payment_settings w ON w.tenant_id = n.tenant_id
   WHERE n.id = p_id
$$;

-- 2. Making one -------------------------------------------------------------------------------
-- As 0038, with one more kind of invoice.
CREATE OR REPLACE FUNCTION app.tg_invoice_document_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  -- Nobody at work: only the owner, for the data migration (architecture/09).
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NEW; END IF;
  NEW.made_by := coalesce(app.current_user_id(), NEW.made_by);
  NEW.made_at := now();
  -- They take turns on the invoice, and none of it changes in between.
  PERFORM 1 FROM app.invoices n
   WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.invoice_id FOR NO KEY UPDATE;
  PERFORM 1 FROM app.provider_invoices n
   WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.provider_invoice_id FOR NO KEY UPDATE;
  NEW.number := 1 + (SELECT count(*) FROM app.invoice_documents d
                      WHERE d.tenant_id = NEW.tenant_id AND (d.invoice_id = NEW.invoice_id
                         OR d.provider_invoice_id = NEW.provider_invoice_id));
  -- No such invoice: the foreign key refuses it.
  NEW.snapshot := coalesce(
    CASE WHEN NEW.provider_invoice_id IS NULL THEN app.invoice_snapshot(NEW.invoice_id)
         ELSE app.provider_invoice_snapshot(NEW.provider_invoice_id) END, '{}');
  RETURN NEW;
END
$$;

CREATE FUNCTION app.tg_invoice_document_on_one() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  IF num_nonnulls(NEW.invoice_id, NEW.provider_invoice_id) <> 1 THEN
    RAISE EXCEPTION 'of one invoice only' USING ERRCODE = '23514',
      CONSTRAINT = 'invoice_documents_of_one';
  END IF;
  RETURN NULL;
END
$$;
-- AFTER, so row level security and the foreign keys speak first. invoice_document_rules (0038)
-- still says who may make one, and that it never changes.
CREATE TRIGGER invoice_document_on_one AFTER INSERT ON app.invoice_documents
  FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_document_on_one();

REVOKE ALL ON FUNCTION app.provider_invoice_snapshot(uuid), app.tg_invoice_document_on_one()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.provider_invoice_snapshot(uuid) TO labflow_app;
