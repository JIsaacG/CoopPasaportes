-- 0007 · Pagos reportados desde el portal del socio.
-- Decisión de la cooperativa (11-nov-2026): el socio o cliente reporta desde su portal un pago que ya hizo (cuota o abono a un
-- préstamo, aportación mensual o depósito de ahorro navideño) y sube el comprobante. El reporte NO es un cobro: no mueve dinero
-- ni saldos. Lo verifica la cuenta del personal que opera ese producto (o gerencia): al aprobarlo se registra el recibo oficial
-- con ese mismo comprobante en la cuenta fija del producto; al rechazarlo, el motivo queda a la vista del socio.
-- El reporte y la decisión son de solo inserción: una decisión por reporte, sin cambios ni borrados.
-- Adjuntos: mientras espera, el comprobante está en documents/pendientes_de_verificacion/<socio>/; al decidirse pasa a la carpeta
-- oficial del producto (aprobado, con el folio del recibo) o a socios/<socio>/pagos_rechazados/. La decisión guarda la ruta final
-- y su huella, que debe ser la del archivo que subió el socio.

/* ───────── Cuenta fija de cada producto para los pagos del portal ───────── */
ALTER TABLE settings ADD COLUMN portal_accounts jsonb NOT NULL DEFAULT '{}'
  CONSTRAINT cuentas_del_portal CHECK (jsonb_typeof(portal_accounts) = 'object' AND portal_accounts - ARRAY['SPIN_OFF', 'PRESTAMO_GENERAL', 'AHORRO_NAVIDENO'] = '{}'::jsonb);

/* ───────── Pago reportado ───────── */
CREATE TABLE payment_report (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member (id),
  kind text NOT NULL CONSTRAINT tipo_de_pago CHECK (kind IN ('CUOTA', 'ABONO', 'APORTACION', 'NAVIDENO')),
  product_code codigo_producto NOT NULL,
  loan_id uuid REFERENCES loan (id),
  obligation_id text REFERENCES contribution_obligation (id),
  amount monto NOT NULL,
  deposit_date date NOT NULL,
  reference text NOT NULL DEFAULT '' CHECK (length(reference) <= 80),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  object_key text NOT NULL UNIQUE CHECK (object_key ~ '^[a-z0-9][a-z0-9/_.-]+$' AND length(object_key) BETWEEN 10 AND 300),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  sha256 hash_sha256 NOT NULL,
  reported_by uuid NOT NULL REFERENCES app_user (id),
  reported_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT prestamo_del_pago CHECK ((kind IN ('CUOTA', 'ABONO')) = (loan_id IS NOT NULL)),
  CONSTRAINT producto_del_pago CHECK (CASE kind WHEN 'APORTACION' THEN product_code = 'NORMAL' WHEN 'NAVIDENO' THEN product_code = 'NAVIDENO' ELSE true END),
  CONSTRAINT obligacion_de_aportacion CHECK (obligation_id IS NULL OR kind = 'APORTACION'),
  CONSTRAINT deposito_no_futuro CHECK (deposit_date <= (reported_at AT TIME ZONE 'America/Tegucigalpa')::date)
);
CREATE INDEX payment_report_member_idx ON payment_report (member_id);
COMMENT ON TABLE payment_report IS 'Pagos que el socio reporta desde su portal con el comprobante; no son cobros hasta que el personal los aprueba (decisión del 11-nov-2026).';

-- El préstamo es del mismo afiliado, de ese producto y está vigente; la obligación es del mismo afiliado; solo los socios aportan.
CREATE FUNCTION tg_pago_reportado_coherente() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
BEGIN
  IF NEW.loan_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM loan l WHERE l.id = NEW.loan_id AND l.member_id = NEW.member_id AND l.product_code = NEW.product_code AND l.status = 'DESEMBOLSADO') THEN
    RAISE EXCEPTION 'El pago reportado debe ser de un préstamo vigente del mismo afiliado y de su producto' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.obligation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM contribution_obligation o WHERE o.id = NEW.obligation_id AND o.member_id = NEW.member_id) THEN
    RAISE EXCEPTION 'La aportación reportada debe ser del mismo afiliado' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind = 'APORTACION' AND NOT EXISTS (SELECT 1 FROM member m WHERE m.id = NEW.member_id AND m.kind = 'SOCIO') THEN
    RAISE EXCEPTION 'Solo los socios reportan aportaciones (un cliente no aporta)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER coherente BEFORE INSERT ON payment_report FOR EACH ROW EXECUTE FUNCTION tg_pago_reportado_coherente();
CREATE TRIGGER solo_insercion BEFORE UPDATE OR DELETE ON payment_report FOR EACH ROW EXECUTE FUNCTION tg_solo_insercion();
CREATE TRIGGER solo_insercion_truncate BEFORE TRUNCATE ON payment_report FOR EACH STATEMENT EXECUTE FUNCTION tg_solo_insercion();

/* ───────── Decisión del personal ───────── */
CREATE TABLE payment_report_decision (
  report_id uuid PRIMARY KEY REFERENCES payment_report (id),
  status text NOT NULL CONSTRAINT estado_de_la_decision CHECK (status IN ('APROBADO', 'RECHAZADO')),
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 300),
  receipt_id uuid UNIQUE REFERENCES receipt (id),
  -- Al decidir, el comprobante sale de la carpeta de pendientes: a la oficial del producto (aprobado) o a pagos_rechazados.
  object_key text NOT NULL UNIQUE CHECK (object_key ~ '^[a-z0-9][a-z0-9/_.-]+$' AND length(object_key) BETWEEN 10 AND 300),
  sha256 hash_sha256 NOT NULL,
  decided_by uuid NOT NULL REFERENCES app_user (id),
  decided_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT aprobado_con_recibo CHECK (status <> 'APROBADO' OR receipt_id IS NOT NULL),
  CONSTRAINT rechazo_con_motivo CHECK (status <> 'RECHAZADO' OR (receipt_id IS NULL AND length(btrim(reason)) >= 3))
);
COMMENT ON TABLE payment_report_decision IS 'Aprobación (con el recibo que se registró) o rechazo (con motivo) de un pago reportado. Una por reporte, de solo inserción.';

-- El archivo que se movió es el mismo que subió el socio (misma huella). El recibo de la aprobación es del mismo afiliado y lleva
-- ese archivo como comprobante. Si el personal corrigió el monto o la fecha de lo reportado, el motivo es obligatorio.
CREATE FUNCTION tg_decision_coherente() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
DECLARE p payment_report%ROWTYPE; r receipt%ROWTYPE;
BEGIN
  SELECT * INTO p FROM payment_report WHERE id = NEW.report_id;
  IF NEW.sha256 IS DISTINCT FROM p.sha256 THEN
    RAISE EXCEPTION 'El comprobante que se archivó no es el que subió el socio (la huella no coincide)' USING ERRCODE = 'check_violation';
  END IF;
  -- Sin recibo, responde la restricción aprobado_con_recibo.
  IF NEW.status = 'APROBADO' AND NEW.receipt_id IS NOT NULL THEN
    SELECT * INTO r FROM receipt WHERE id = NEW.receipt_id;
    IF r.member_id IS DISTINCT FROM p.member_id THEN
      RAISE EXCEPTION 'El recibo de la aprobación debe ser del mismo afiliado que reportó el pago' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM receipt_proof f WHERE f.receipt_id = r.id AND f.object_key = NEW.object_key AND f.sha256 = p.sha256) THEN
      RAISE EXCEPTION 'El recibo de la aprobación debe llevar el comprobante que subió el socio' USING ERRCODE = 'check_violation';
    END IF;
    IF (r.total <> p.amount OR r.business_date <> p.deposit_date) AND length(btrim(NEW.reason)) < 3 THEN
      RAISE EXCEPTION 'Se corrigió el monto o la fecha de lo reportado: escriba el motivo de la corrección' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER coherente BEFORE INSERT ON payment_report_decision FOR EACH ROW EXECUTE FUNCTION tg_decision_coherente();
CREATE TRIGGER solo_insercion BEFORE UPDATE OR DELETE ON payment_report_decision FOR EACH ROW EXECUTE FUNCTION tg_solo_insercion();
CREATE TRIGGER solo_insercion_truncate BEFORE TRUNCATE ON payment_report_decision FOR EACH STATEMENT EXECUTE FUNCTION tg_solo_insercion();

/* ───────── Privilegios y RLS ───────── */
ALTER TABLE payment_report ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_report_decision ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON payment_report, payment_report_decision TO coomudh_app;
GRANT SELECT ON payment_report, payment_report_decision TO coomudh_lectura;

-- El socio ve los suyos; el personal, todos (la bandeja de cada cuenta filtra por su producto en el servidor).
CREATE POLICY ver ON payment_report FOR SELECT TO coomudh_app USING ((SELECT ctx_staff_read()) OR member_id = (SELECT ctx_member_id()));
-- Solo el propio socio reporta, a su nombre y desde su sesión: el personal registra los cobros directamente.
CREATE POLICY crear ON payment_report FOR INSERT TO coomudh_app
  WITH CHECK ((SELECT ctx_role()) = 'SOCIO' AND member_id = (SELECT ctx_member_id()) AND reported_by = (SELECT ctx_user_id()));
CREATE POLICY lectura_auditor ON payment_report FOR SELECT TO coomudh_lectura USING (true);

CREATE POLICY ver ON payment_report_decision FOR SELECT TO coomudh_app USING (EXISTS (SELECT 1 FROM payment_report p WHERE p.id = report_id));
-- Decide el personal que opera el producto del pago (o una cuenta sin alcance), a su propio nombre.
CREATE POLICY crear ON payment_report_decision FOR INSERT TO coomudh_app
  WITH CHECK ((SELECT ctx_staff_write()) AND decided_by = (SELECT ctx_user_id())
    AND EXISTS (SELECT 1 FROM payment_report p WHERE p.id = report_id AND ctx_product_ok(p.product_code)));
CREATE POLICY lectura_auditor ON payment_report_decision FOR SELECT TO coomudh_lectura USING (true);
