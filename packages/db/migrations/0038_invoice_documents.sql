-- 0038 Invoice PDFs (P1-12d). REQ-FIN-02, REQ-FIN-08, REQ-SET-03, REQ-ACC-23, D-02, D-46,
-- D-59. Runs as labflow_owner. Forward only.
--
-- An invoice changes until it is paid, and paper doesn't. So each PDF is a document of its
-- own, with what the invoice said at that moment. The database writes that, whatever it is
-- told. The worker makes the PDF from it and adds the file once.

CREATE TABLE app.invoice_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants (id) ON DELETE RESTRICT,
  invoice_id uuid NOT NULL,
  -- 1, 2, 3 on each invoice.
  number integer NOT NULL,
  -- What it prints. Written here, never by the API.
  snapshot jsonb NOT NULL,
  made_by uuid NOT NULL,
  made_at timestamptz NOT NULL DEFAULT now(),
  -- null: the PDF is being made.
  file_id uuid,
  CONSTRAINT invoice_documents_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT invoice_documents_number_key UNIQUE (tenant_id, invoice_id, number),
  CONSTRAINT invoice_documents_invoice_fk FOREIGN KEY (tenant_id, invoice_id)
    REFERENCES app.invoices (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT invoice_documents_file_fk FOREIGN KEY (tenant_id, file_id)
    REFERENCES app.files (tenant_id, id) ON DELETE RESTRICT
);
SELECT platform.apply_tenant_rls('app.invoice_documents');
REVOKE UPDATE ON app.invoice_documents FROM labflow_app;
GRANT UPDATE (file_id) ON app.invoice_documents TO labflow_app;

-- 1. What an invoice says now -----------------------------------------------------------------
-- Test names, codes and prices. Never a result (REQ-ACC-23), and no staff names. Everything
-- but 'generated' is the same until something on the invoice, the lab or the day changes.
CREATE FUNCTION app.invoice_snapshot(p_invoice_id uuid) RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path = pg_catalog
  AS $$
  SELECT jsonb_build_object(
    'lab', jsonb_build_object(
      'name', lab.name, 'address', lab.address, 'city', lab.city, 'poBox', lab.po_box,
      'phone', lab.phone, 'email', lab.email, 'logoFileId', b.logo_file_id,
      'header', b.report_header, 'footer', b.invoice_footer),
    'number', n.invoice_number,
    -- On paper it has been handed over, so it is never still pending (D-46).
    'status', CASE s.status WHEN 'pending' THEN 'sent' ELSE s.status END,
    'date', to_char(n.issue_date, 'FMDD Mon YYYY'),
    'due', to_char(n.due_date, 'FMDD Mon YYYY'),
    'overdueSince', CASE WHEN s.status = 'overdue' THEN to_char(n.due_date + 1, 'FMDD Mon YYYY') END,
    'patient', jsonb_build_object(
      'name', p.full_name, 'number', p.patient_number, 'phone', p.phone),
    'billedTo', CASE WHEN r.id IS NOT NULL THEN jsonb_build_object(
      'name', r.name, 'memberNumber', v.provider_member_number) END,
    'lines', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'category', c.name, 'name', l.description, 'code', l.code,
               'listPrice', l.list_price::text, 'price', l.price::text)
               ORDER BY c.sort_order, c.name, l.sort_order, l.id), '[]')
        FROM app.invoice_lines l
        JOIN app.orders o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
        JOIN app.catalog_items i ON i.tenant_id = o.tenant_id AND i.id = o.catalog_item_id
        JOIN app.test_categories c ON c.tenant_id = i.tenant_id AND c.id = i.category_id
       WHERE l.tenant_id = n.tenant_id AND l.invoice_id = n.id AND o.cancelled_at IS NULL),
    'subtotal', (n.total + n.discount)::text,
    'discount', CASE WHEN n.discount > 0 THEN (
      SELECT jsonb_build_object('kind', replace(a.kind, 'discount_', ''), 'value', a.value::text,
               'label', a.reason, 'amount', n.discount::text)
        FROM app.invoice_adjustments a
       WHERE a.tenant_id = n.tenant_id AND a.invoice_id = n.id AND a.invoice_line_id IS NULL
       ORDER BY a.number DESC LIMIT 1) END,
    'total', n.total::text,
    'paid', n.amount_paid::text,
    'balance', (n.total - n.amount_paid)::text,
    'payments', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'date', to_char(y.paid_on, 'FMDD Mon YYYY'), 'method', y.method,
               'reference', y.reference, 'amount', y.amount::text, 'voided', y.void_reason)
               ORDER BY y.paid_on, y.recorded_at, y.id), '[]')
        FROM app.payments y
       WHERE y.tenant_id = n.tenant_id AND y.invoice_id = n.id),
    -- The lab's own (REQ-SET-03). null: it has not said how to pay.
    'howToPay', CASE WHEN w.id IS NOT NULL THEN jsonb_build_object(
      'mpesa', CASE WHEN w.mpesa_kind <> 'none' THEN jsonb_build_object(
        'kind', w.mpesa_kind, 'number', w.mpesa_number,
        'account', CASE w.mpesa_reference
          WHEN 'invoice_number' THEN n.invoice_number
          WHEN 'patient_id' THEN p.patient_number
          ELSE w.mpesa_account END) END,
      'bank', CASE WHEN w.bank_name IS NOT NULL THEN jsonb_build_object(
        'name', w.bank_name, 'branch', w.bank_branch, 'accountName', w.bank_account_name,
        'accountNumber', w.bank_account_number) END) END,
    'cancelled', CASE WHEN n.cancelled_at IS NOT NULL THEN jsonb_build_object(
      'date', to_char(n.cancelled_at AT TIME ZONE lab.timezone, 'FMDD Mon YYYY'),
      'reason', n.cancel_reason) END,
    'generated', to_char(now() AT TIME ZONE lab.timezone, 'FMDD Mon YYYY, HH24:MI'))
    FROM app.invoices n
    JOIN app.tenants lab ON lab.id = n.tenant_id
    JOIN app.visits v ON v.tenant_id = n.tenant_id AND v.id = n.visit_id
    JOIN app.patients p ON p.tenant_id = v.tenant_id AND p.id = v.patient_id
    CROSS JOIN LATERAL (
      SELECT app.invoice_status(n, app.lab_today(n.tenant_id)) AS status) s
    LEFT JOIN app.providers r ON r.tenant_id = n.tenant_id AND r.id = n.bill_to_provider_id
    LEFT JOIN app.lab_branding_settings b ON b.tenant_id = n.tenant_id
    LEFT JOIN app.lab_payment_settings w ON w.tenant_id = n.tenant_id
   WHERE n.id = p_invoice_id
$$;

-- 2. Making one -------------------------------------------------------------------------------
CREATE FUNCTION app.tg_invoice_document_stamp() RETURNS trigger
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
  NEW.number := 1 + (SELECT count(*) FROM app.invoice_documents d
                      WHERE d.tenant_id = NEW.tenant_id AND d.invoice_id = NEW.invoice_id);
  -- No such invoice: the foreign key refuses it.
  NEW.snapshot := coalesce(app.invoice_snapshot(NEW.invoice_id), '{}');
  RETURN NEW;
END
$$;
CREATE TRIGGER invoice_document_stamp BEFORE INSERT ON app.invoice_documents
  FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_document_stamp();

CREATE FUNCTION app.tg_invoice_document_rules() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF app.current_user_id() IS NULL AND current_user = 'labflow_owner' THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.file_id IS NOT NULL OR NOT EXISTS (
         SELECT 1 FROM app.memberships m
          WHERE m.tenant_id = NEW.tenant_id AND m.user_id = app.current_user_id()
            AND m.status = 'active') THEN
      RAISE EXCEPTION 'only a member can ask for an invoice' USING ERRCODE = '23514',
        CONSTRAINT = 'invoice_documents_member';
    END IF;
    -- D-02.
    IF NOT EXISTS (SELECT 1 FROM app.tenants t
                    WHERE t.id = NEW.tenant_id AND t.status = 'active') THEN
      RAISE EXCEPTION 'this lab can not issue invoices' USING ERRCODE = '23514',
        CONSTRAINT = 'invoice_documents_lab_active';
    END IF;
    RETURN NULL;
  END IF;
  -- The worker, which is nobody, adds the PDF once.
  IF to_jsonb(NEW) - 'file_id' <> to_jsonb(OLD) - 'file_id' OR OLD.file_id IS NOT NULL
     OR NEW.file_id IS NULL OR app.current_user_id() IS NOT NULL OR NOT EXISTS (
       SELECT 1 FROM app.files f
        WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.file_id AND f.kind = 'invoice_pdf'
          AND f.uploaded_by IS NULL) THEN
    RAISE EXCEPTION 'an invoice document never changes' USING ERRCODE = '23514',
      CONSTRAINT = 'invoice_documents_fixed';
  END IF;
  RETURN NULL;
END
$$;
-- AFTER, so row level security and the foreign keys speak first.
CREATE TRIGGER invoice_document_rules AFTER INSERT OR UPDATE ON app.invoice_documents
  FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_document_rules();

-- 3. Sent (D-46) ------------------------------------------------------------------------------
-- Set once there is a PDF to hand out, to the moment it happens, and never taken back.
CREATE FUNCTION app.tg_invoice_sent() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
BEGIN
  NEW.sent_at := CASE WHEN OLD.sent_at IS NOT NULL THEN OLD.sent_at
                      WHEN NEW.sent_at IS NOT NULL THEN now() END;
  IF NEW.sent_at IS NOT NULL AND OLD.sent_at IS NULL
     AND (app.current_user_id() IS NOT NULL OR current_user <> 'labflow_owner')
     AND NOT EXISTS (
       SELECT 1 FROM app.invoice_documents d
        WHERE d.tenant_id = NEW.tenant_id AND d.invoice_id = NEW.id AND d.file_id IS NOT NULL) THEN
    RAISE EXCEPTION 'nothing was made to hand out' USING ERRCODE = '23514',
      CONSTRAINT = 'invoices_sent_document';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER invoice_sent BEFORE UPDATE OF sent_at ON app.invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_sent();
GRANT UPDATE (sent_at) ON app.invoices TO labflow_app;

REVOKE ALL ON FUNCTION app.invoice_snapshot(uuid), app.tg_invoice_document_stamp(),
  app.tg_invoice_document_rules(), app.tg_invoice_sent() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invoice_snapshot(uuid) TO labflow_app;
