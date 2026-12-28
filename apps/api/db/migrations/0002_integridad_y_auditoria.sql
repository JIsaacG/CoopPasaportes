-- 0002 · Integridad financiera, inmutabilidad, historial y auditoría encadenada.
-- Los triggers aplican a TODOS los roles. El propietario de la base todavía puede desactivarlos:
-- por eso la auditoría tiene además una copia externa con verificación (docs/seguridad/BASE_DE_DATOS.md).

/* ───────── Solo inserción ───────── */
CREATE FUNCTION tg_solo_insercion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La tabla % solo admite inserciones (% rechazado)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['event', 'journal_entry', 'journal_line', 'audit_log', 'row_history', 'idempotency_key',
    'receipt_allocation', 'receipt_proof', 'receipt_reversal', 'loan_approval', 'loan_exception', 'loan_refinance'] LOOP
    EXECUTE format('CREATE TRIGGER solo_insercion BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION tg_solo_insercion()', t);
    EXECUTE format('CREATE TRIGGER solo_insercion_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION tg_solo_insercion()', t);
  END LOOP;
  -- Tablas que admiten un único cambio controlado (anulación) pero nunca borrado.
  FOREACH t IN ARRAY ARRAY['receipt', 'savings_move', 'loan_payment', 'closing_row', 'contribution_obligation', 'member', 'loan',
    'loan_ledger_line', 'product_version', 'treasury_account', 'app_user', 'member_pii', 'settings', 'closing'] LOOP
    EXECUTE format('CREATE TRIGGER sin_borrado BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION tg_solo_insercion()', t);
    EXECUTE format('CREATE TRIGGER sin_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION tg_solo_insercion()', t);
  END LOOP;
END $$;

/* ───────── Anulación por reverso: el único cambio permitido en recibos y movimientos ───────── */
CREATE FUNCTION tg_solo_anulacion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'reversal_receipt_id') IS DISTINCT FROM (to_jsonb(OLD) - 'reversal_receipt_id')
     OR OLD.reversal_receipt_id IS NOT NULL OR NEW.reversal_receipt_id IS NULL THEN
    RAISE EXCEPTION '% es un movimiento confirmado: solo se anula una vez, mediante el reverso de su recibo', TG_TABLE_NAME
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER solo_anulacion BEFORE UPDATE ON savings_move FOR EACH ROW EXECUTE FUNCTION tg_solo_anulacion();
CREATE TRIGGER solo_anulacion BEFORE UPDATE ON loan_payment FOR EACH ROW EXECUTE FUNCTION tg_solo_anulacion();

CREATE FUNCTION tg_recibo_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'reversed') IS DISTINCT FROM (to_jsonb(OLD) - 'reversed') OR OLD.reversed OR NOT NEW.reversed
     OR NOT EXISTS (SELECT 1 FROM receipt_reversal r WHERE r.receipt_id = NEW.id) THEN
    RAISE EXCEPTION 'El recibo % está confirmado: solo se corrige con un reverso vinculado y con motivo', OLD.folio
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER recibo_inmutable BEFORE UPDATE ON receipt FOR EACH ROW EXECUTE FUNCTION tg_recibo_inmutable();

-- Al registrar el reverso se marca el recibo; el reverso debe ser el asiento espejo del original.
CREATE FUNCTION tg_reverso_de_recibo() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
DECLARE v_entry uuid;
BEGIN
  SELECT journal_entry_id INTO v_entry FROM receipt WHERE id = NEW.receipt_id;
  IF v_entry IS NOT NULL AND NOT EXISTS (SELECT 1 FROM journal_entry e WHERE e.id = NEW.journal_entry_id AND e.reverses_entry_id = v_entry) THEN
    RAISE EXCEPTION 'El asiento del reverso debe revertir el asiento del recibo' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  UPDATE receipt SET reversed = true WHERE id = NEW.receipt_id;
  RETURN NULL;
END $$;
CREATE TRIGGER reverso_de_recibo AFTER INSERT ON receipt_reversal FOR EACH ROW EXECUTE FUNCTION tg_reverso_de_recibo();

/* ───────── Partida doble: cada asiento cuadra al confirmar la transacción ───────── */
CREATE FUNCTION tg_asiento_cuadrado() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
DECLARE v_entry uuid; v_lines integer; v_dr numeric; v_cr numeric; v_rev uuid; v_bad integer;
BEGIN
  IF TG_TABLE_NAME = 'journal_entry' THEN v_entry := NEW.id; ELSE v_entry := NEW.entry_id; END IF;
  SELECT count(*), coalesce(sum(debit), 0), coalesce(sum(credit), 0) INTO v_lines, v_dr, v_cr FROM journal_line WHERE entry_id = v_entry;
  IF v_lines < 2 THEN
    RAISE EXCEPTION 'El asiento % necesita al menos dos líneas', v_entry USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF v_dr <> v_cr THEN
    RAISE EXCEPTION 'Asiento % descuadrado: debe % ≠ haber %', v_entry, v_dr, v_cr USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT reverses_entry_id INTO v_rev FROM journal_entry WHERE id = v_entry;
  IF v_rev IS NOT NULL THEN
    -- Espejo: en cada cuenta, (debe − haber) del reverso + (debe − haber) del original = 0.
    SELECT count(*) INTO v_bad FROM (
      SELECT account, sum(debit - credit) AS s FROM journal_line WHERE entry_id IN (v_entry, v_rev) GROUP BY account) x
    WHERE s <> 0;
    IF v_bad > 0 THEN
      RAISE EXCEPTION 'El asiento % no es el espejo del asiento % que dice revertir', v_entry, v_rev USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER asiento_cuadrado AFTER INSERT ON journal_entry DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION tg_asiento_cuadrado();
CREATE CONSTRAINT TRIGGER asiento_cuadrado AFTER INSERT ON journal_line DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION tg_asiento_cuadrado();

/* ───────── Recibo: las líneas suman el total ───────── */
CREATE FUNCTION tg_recibo_cuadra() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
DECLARE v_id uuid; v_total numeric; v_sum numeric;
BEGIN
  IF TG_TABLE_NAME = 'receipt' THEN v_id := NEW.id; ELSE v_id := NEW.receipt_id; END IF;
  SELECT total INTO v_total FROM receipt WHERE id = v_id;
  SELECT coalesce(sum(amount), 0) INTO v_sum FROM receipt_allocation WHERE receipt_id = v_id;
  IF v_sum <> v_total THEN
    RAISE EXCEPTION 'Recibo %: las líneas suman % y el total es %', v_id, v_sum, v_total USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER recibo_cuadra AFTER INSERT ON receipt DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION tg_recibo_cuadra();
CREATE CONSTRAINT TRIGGER recibo_cuadra AFTER INSERT ON receipt_allocation DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION tg_recibo_cuadra();

/* ───────── Ahorro: un movimiento del sistema no deja saldo negativo ───────── */
CREATE FUNCTION tg_ahorro_no_negativo() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
DECLARE v_regular numeric; v_navideno numeric;
BEGIN
  IF NEW.source <> 'SISTEMA' THEN RETURN NULL; END IF;
  SELECT coalesce(sum(CASE kind WHEN 'APORTE' THEN amount WHEN 'DIVIDENDO' THEN amount WHEN 'RETIRO' THEN -amount ELSE 0 END), 0),
         coalesce(sum(CASE kind WHEN 'NAVIDENO' THEN amount WHEN 'RETIRO_NAVIDENO' THEN -amount ELSE 0 END), 0)
    INTO v_regular, v_navideno
    FROM savings_move WHERE member_id = NEW.member_id AND reversal_receipt_id IS NULL;
  IF v_regular < 0 OR v_navideno < 0 THEN
    RAISE EXCEPTION 'El movimiento deja al afiliado con saldo negativo (aportaciones %, navideño %)', v_regular, v_navideno
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER ahorro_no_negativo AFTER INSERT OR UPDATE ON savings_move DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION tg_ahorro_no_negativo();

/* ───────── Caja y bancos: código y saldo inicial fijos; solo se desactiva en cero ───────── */
CREATE VIEW treasury_balance WITH (security_barrier, security_invoker) AS
  SELECT t.id, t.code, coalesce(sum(l.debit - l.credit), 0)::numeric AS balance
  FROM treasury_account t LEFT JOIN journal_line l ON l.account = 'TESORERIA:' || t.code
  GROUP BY t.id, t.code;

CREATE FUNCTION tg_cuenta_caja() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
DECLARE v_balance numeric;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO ledger_account (code, name, kind, treasury_account_id) VALUES ('TESORERIA:' || NEW.code, NEW.name, 'ACTIVO', NEW.id);
    RETURN NEW;
  END IF;
  IF NEW.code <> OLD.code OR NEW.opening_balance <> OLD.opening_balance OR NEW.kind <> OLD.kind THEN
    RAISE EXCEPTION 'El código, el tipo y el saldo inicial de la cuenta % no se cambian (los asientos dependen de ellos)', OLD.code
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.active AND NOT NEW.active THEN
    SELECT coalesce(sum(debit - credit), 0) INTO v_balance FROM journal_line WHERE account = 'TESORERIA:' || OLD.code;
    IF v_balance <> 0 THEN
      RAISE EXCEPTION 'La cuenta % tiene saldo %: primero traslade el dinero', OLD.code, v_balance USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cuenta_caja_alta AFTER INSERT ON treasury_account FOR EACH ROW EXECUTE FUNCTION tg_cuenta_caja();
CREATE TRIGGER cuenta_caja_cambio BEFORE UPDATE ON treasury_account FOR EACH ROW EXECUTE FUNCTION tg_cuenta_caja();

/* ───────── Productos: una versión aprobada no cambia sus condiciones ───────── */
CREATE FUNCTION tg_producto_versionado() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_ok boolean;
BEGIN
  IF OLD.status = 'DRAFT' THEN
    IF NEW.status NOT IN ('DRAFT', 'APPROVED') THEN
      RAISE EXCEPTION 'Un borrador solo pasa a APPROVED' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.product_code <> OLD.product_code OR NEW.version <> OLD.version THEN
      RAISE EXCEPTION 'El código y la versión del producto no se cambian' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  v_ok := (OLD.status, NEW.status) IN (('APPROVED', 'APPROVED'), ('APPROVED', 'ACTIVE'), ('APPROVED', 'RETIRED'), ('ACTIVE', 'ACTIVE'), ('ACTIVE', 'RETIRED'), ('RETIRED', 'RETIRED'));
  IF NOT v_ok THEN
    RAISE EXCEPTION 'Transición de producto no permitida: % → %', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'effective_from', 'revision']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'effective_from', 'revision'])
     OR (OLD.status <> 'APPROVED' AND NEW.effective_from IS DISTINCT FROM OLD.effective_from) THEN
    RAISE EXCEPTION 'La versión % de % ya fue aprobada: sus condiciones no cambian; cree una versión nueva', OLD.version, OLD.product_code
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER producto_versionado BEFORE UPDATE ON product_version FOR EACH ROW EXECUTE FUNCTION tg_producto_versionado();

/* ───────── Préstamos: transiciones válidas y condiciones congeladas ───────── */
CREATE FUNCTION tg_prestamo() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
DECLARE v_ok boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.origin = 'SISTEMA' AND NEW.status <> 'SOLICITADO' THEN
      RAISE EXCEPTION 'Un préstamo nuevo empieza SOLICITADO (no %)', NEW.status USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM product_version p WHERE p.id = NEW.product_version_id AND p.product_code = NEW.product_code) THEN
      RAISE EXCEPTION 'El código de producto no coincide con la versión' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status <> OLD.status THEN
    v_ok := (OLD.status, NEW.status) IN (
      ('SOLICITADO', 'EN_REVISION'), ('SOLICITADO', 'APROBADO'), ('SOLICITADO', 'RECHAZADO'), ('SOLICITADO', 'DESISTIDO'),
      ('EN_REVISION', 'APROBADO'), ('EN_REVISION', 'RECHAZADO'), ('EN_REVISION', 'DESISTIDO'),
      ('APROBADO', 'DESEMBOLSADO'), ('APROBADO', 'RECHAZADO'), ('APROBADO', 'DESISTIDO'), ('APROBADO', 'APROBACION_VENCIDA'),
      ('DESEMBOLSADO', 'CANCELADO_POR_PAGO'));
    -- Reabrir un préstamo pagado solo es válido si en esta misma transacción se anuló un recibo que le abonaba.
    IF NOT v_ok AND OLD.status = 'CANCELADO_POR_PAGO' AND NEW.status = 'DESEMBOLSADO' THEN
      v_ok := EXISTS (SELECT 1 FROM receipt_reversal r JOIN receipt_allocation a ON a.receipt_id = r.receipt_id
                      WHERE a.loan_id = NEW.id AND r.txid = txid_current());
    END IF;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'Transición de préstamo no permitida: % → %', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF NEW.id <> OLD.id OR NEW.number <> OLD.number OR NEW.member_id <> OLD.member_id OR NEW.origin <> OLD.origin OR NEW.requested_at <> OLD.requested_at THEN
    RAISE EXCEPTION 'La identidad del préstamo % no se cambia', OLD.number USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.contract IS NOT NULL AND NEW.contract IS DISTINCT FROM OLD.contract THEN
    RAISE EXCEPTION 'Las condiciones aprobadas del préstamo % no se cambian retroactivamente', OLD.number USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status NOT IN ('SOLICITADO', 'EN_REVISION')
     AND (NEW.principal <> OLD.principal OR NEW.installments <> OLD.installments OR NEW.product_version_id <> OLD.product_version_id
          OR NEW.guarantor_member_id IS DISTINCT FROM OLD.guarantor_member_id) THEN
    RAISE EXCEPTION 'El monto, el plazo, el producto y el aval del préstamo % quedan fijos al aprobarse', OLD.number USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.disbursement_date IS NOT NULL AND (NEW.disbursement_date IS DISTINCT FROM OLD.disbursement_date OR NEW.disbursement_account_id IS DISTINCT FROM OLD.disbursement_account_id) THEN
    RAISE EXCEPTION 'El desembolso del préstamo % ya está registrado', OLD.number USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER prestamo_alta BEFORE INSERT ON loan FOR EACH ROW EXECUTE FUNCTION tg_prestamo();
CREATE TRIGGER prestamo_cambio BEFORE UPDATE ON loan FOR EACH ROW EXECUTE FUNCTION tg_prestamo();

-- El plan de pagos se fija al desembolsar (salvo al crear el préstamo en la misma transacción, como en una importación).
CREATE FUNCTION tg_plan_fijo() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
DECLARE v_loan uuid; v_status estado_prestamo; v_txid bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN v_loan := OLD.loan_id; ELSE v_loan := NEW.loan_id; END IF;
  SELECT status, created_txid INTO v_status, v_txid FROM loan WHERE id = v_loan;
  IF v_status IN ('DESEMBOLSADO', 'CANCELADO_POR_PAGO') AND v_txid <> txid_current() THEN
    RAISE EXCEPTION 'El plan de pagos de un préstamo desembolsado no se modifica' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER plan_fijo BEFORE INSERT OR UPDATE OR DELETE ON loan_schedule_row FOR EACH ROW EXECUTE FUNCTION tg_plan_fijo();

-- Aprobación doble: el aprobador no es quien solicitó.
CREATE FUNCTION tg_aprobacion() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM loan l WHERE l.id = NEW.loan_id AND l.origin = 'SISTEMA' AND l.requested_by = NEW.approver) THEN
    RAISE EXCEPTION 'Quien solicita un crédito no puede aprobarlo' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aprobacion_separada BEFORE INSERT ON loan_approval FOR EACH ROW EXECUTE FUNCTION tg_aprobacion();

/* ───────── Cierres: un cierre confirmado no cambia y los períodos no se solapan ───────── */
CREATE FUNCTION tg_cierre() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status = 'CONFIRMADO' THEN
    RAISE EXCEPTION 'El cierre % está confirmado y no se modifica', OLD.label USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status = 'CONFIRMADO' AND EXISTS (
       SELECT 1 FROM closing c WHERE c.id <> NEW.id AND c.status = 'CONFIRMADO'
         AND daterange(c.period_start, c.period_end, '[)') && daterange(NEW.period_start, NEW.period_end, '[)')) THEN
    RAISE EXCEPTION 'El período del cierre % se solapa con otro cierre confirmado', NEW.label USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cierre BEFORE INSERT OR UPDATE ON closing FOR EACH ROW EXECUTE FUNCTION tg_cierre();

CREATE FUNCTION tg_fila_de_cierre() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM closing c WHERE c.id = NEW.closing_id AND c.status = 'CONFIRMADO' AND c.created_txid <> txid_current()) THEN
    RAISE EXCEPTION 'Las filas de un cierre confirmado no se modifican' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fila_de_cierre BEFORE INSERT OR UPDATE ON closing_row FOR EACH ROW EXECUTE FUNCTION tg_fila_de_cierre();

/* ───────── Correlativos: solo avanzan ───────── */
CREATE FUNCTION tg_correlativo() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.name <> OLD.name OR NEW.value <= OLD.value THEN
    RAISE EXCEPTION 'El correlativo % solo avanza (% → %)', OLD.name, OLD.value, NEW.value USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER correlativo BEFORE UPDATE ON counter FOR EACH ROW EXECUTE FUNCTION tg_correlativo();

/* ───────── Revisión: control de concurrencia (el adaptador actualiza WHERE revision = esperada) ───────── */
CREATE FUNCTION tg_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW := jsonb_populate_record(NEW, jsonb_build_object('revision', OLD.revision + 1)
    || CASE WHEN to_jsonb(NEW) ? 'updated_at' THEN jsonb_build_object('updated_at', now()) ELSE '{}'::jsonb END);
  RETURN NEW;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['settings', 'member', 'app_user', 'product_version', 'loan'] LOOP
    EXECUTE format('CREATE TRIGGER revision BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION tg_revision()', t);
  END LOOP;
END $$;

/* ───────── Historial: toda modificación de una fila de estado queda registrada ───────── */
CREATE FUNCTION tg_historial() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
DECLARE v_old jsonb := to_jsonb(OLD); v_new jsonb; v_pk text;
BEGIN
  IF TG_OP = 'UPDATE' THEN v_new := to_jsonb(NEW); END IF;
  v_pk := coalesce(v_old ->> 'id', v_old ->> 'member_id', (v_old ->> 'loan_id') || '#' || (v_old ->> 'n'), v_old ->> 'code', 'unica');
  IF TG_TABLE_NAME = 'app_user' THEN
    v_old := v_old - 'password_hash'; v_new := v_new - 'password_hash';
  ELSIF TG_TABLE_NAME = 'member_pii' THEN
    -- Del dato cifrado solo se registra QUÉ campos cambiaron, no su contenido.
    v_new := jsonb_build_object('campos_cambiados', (SELECT coalesce(jsonb_agg(k), '[]') FROM jsonb_object_keys(v_old) k WHERE v_old -> k IS DISTINCT FROM v_new -> k));
    v_old := jsonb_build_object('key_version', v_old -> 'key_version');
  END IF;
  IF v_new IS NOT NULL AND v_new = v_old THEN RETURN NULL; END IF;
  -- ctx_user_id() (0003) valida la sesión: la aplicación no puede atribuir el cambio a otra persona.
  INSERT INTO row_history (table_name, row_pk, op, old_row, new_row, actor_user_id)
    VALUES (TG_TABLE_NAME, v_pk, left(TG_OP, 1), v_old, v_new, ctx_user_id());
  RETURN NULL;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['settings', 'security_policy', 'member', 'member_pii', 'member_document', 'app_user', 'product_version',
    'treasury_account', 'loan', 'loan_ledger_line', 'loan_schedule_row', 'contribution_obligation', 'closing', 'closing_row', 'aux_document'] LOOP
    EXECUTE format('CREATE TRIGGER historial AFTER UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION tg_historial()', t);
  END LOOP;
END $$;

/* ───────── Auditoría encadenada: cada registro incluye el hash del anterior ───────── */
CREATE FUNCTION audit_canonical(a audit_log) RETURNS bytea LANGUAGE sql IMMUTABLE AS $$
  SELECT convert_to(concat_ws(chr(31), a.chain_pos, (extract(epoch FROM a.at) * 1000000)::bigint, a.actor, a.actor_user_id, a.actor_role,
    a.action, a.entity, a.entity_id, a.result, a.reason, a.correlation_id, a.detail::text), 'UTF8')
$$;

-- Último eslabón de la cadena, serializado con un bloqueo de la transacción.
CREATE FUNCTION audit_chain_tail(OUT prev_hash bytea, OUT pos bigint) LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('coomudh.audit_log'));
  SELECT a.hash, a.chain_pos INTO prev_hash, pos FROM audit_log a ORDER BY a.chain_pos DESC NULLS LAST LIMIT 1;
END $$;

-- Se ejecuta con los privilegios de quien inserta: así distingue a la aplicación del propietario (importación histórica).
CREATE FUNCTION tg_auditoria() RETURNS trigger LANGUAGE plpgsql SET search_path = coomudh, pg_catalog AS $$
DECLARE v_tail record;
BEGIN
  IF current_user::text <> (SELECT r.rolname::text FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE c.oid = TG_RELID) THEN
    -- La aplicación no elige el actor ni la hora: salen de la sesión verificada (ctx_*, 0003) y del reloj de la base.
    NEW.actor_user_id := ctx_user_id();
    NEW.actor_role := ctx_role();
    NEW.at := now();
  END IF;
  v_tail := audit_chain_tail();
  NEW.chain_pos := coalesce(v_tail.pos, 0) + 1;
  NEW.prev_hash := v_tail.prev_hash;
  NEW.hash := sha256(coalesce(v_tail.prev_hash, ''::bytea) || audit_canonical(NEW));
  RETURN NEW;
END $$;
CREATE TRIGGER auditoria BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION tg_auditoria();

-- Verifica la cadena completa. Detecta alteraciones hechas incluso por el propietario (salvo que reescriba toda la cadena:
-- para eso existe la copia externa con el último hash publicado).
CREATE FUNCTION audit_verify() RETURNS TABLE (chain_pos bigint, problem text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
DECLARE r audit_log; v_prev hash_sha256; v_expected_pos bigint := 1;
BEGIN
  FOR r IN SELECT * FROM audit_log ORDER BY audit_log.chain_pos LOOP
    IF r.chain_pos <> v_expected_pos THEN chain_pos := r.chain_pos; problem := 'falta el eslabón ' || v_expected_pos; RETURN NEXT; END IF;
    IF r.prev_hash IS DISTINCT FROM v_prev THEN chain_pos := r.chain_pos; problem := 'no enlaza con el registro anterior'; RETURN NEXT; END IF;
    IF r.hash <> sha256(coalesce(v_prev, ''::bytea) || audit_canonical(r)) THEN chain_pos := r.chain_pos; problem := 'contenido alterado'; RETURN NEXT; END IF;
    v_prev := r.hash; v_expected_pos := r.chain_pos + 1;
  END LOOP;
END $$;

/* ───────── Conciliación: saldos que deben coincidir con los movimientos ───────── */
CREATE VIEW reconciliation WITH (security_barrier, security_invoker) AS
  SELECT 'APORTACIONES_AFILIADOS'::text AS cuenta,
         (SELECT coalesce(sum(CASE kind WHEN 'RETIRO' THEN -amount WHEN 'APORTE' THEN amount WHEN 'DIVIDENDO' THEN amount ELSE 0 END), 0)
            FROM savings_move WHERE reversal_receipt_id IS NULL)::numeric AS segun_registros,
         (SELECT coalesce(sum(credit - debit), 0) FROM journal_line WHERE account = 'APORTACIONES_AFILIADOS')::numeric AS segun_contabilidad
  UNION ALL
  SELECT 'AHORRO_NAVIDENO',
         (SELECT coalesce(sum(CASE kind WHEN 'NAVIDENO' THEN amount WHEN 'RETIRO_NAVIDENO' THEN -amount ELSE 0 END), 0)
            FROM savings_move WHERE reversal_receipt_id IS NULL),
         (SELECT coalesce(sum(credit - debit), 0) FROM journal_line WHERE account = 'AHORRO_NAVIDENO')
  UNION ALL
  SELECT 'CARTERA_CREDITOS',
         (SELECT coalesce(sum(principal - paid_capital), 0) FROM loan WHERE status = 'DESEMBOLSADO'),
         (SELECT coalesce(sum(debit - credit), 0) FROM journal_line WHERE account = 'CARTERA_CREDITOS');
COMMENT ON VIEW reconciliation IS 'Diferencia distinta de cero = conciliación pendiente. Revisar en cada respaldo y cierre.';
