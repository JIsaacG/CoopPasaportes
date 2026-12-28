-- 0008 · Anular un préstamo de carga histórica cargado por error.
-- Caso (17-nov-2026): un préstamo navideño histórico se cargó con una fecha de entrega equivocada y el sistema le cobró meses
-- de interés que no corresponden. No se borra ni se edita: gerencia anula sus recibos (receipt_reversal), luego anula el
-- préstamo (el desembolso se revierte con su asiento espejo y el interés capitalizado sale del ingreso) y lo vuelve a cargar.
-- El préstamo anulado queda a la vista, con el motivo, y no vuelve a ningún otro estado.

ALTER TYPE estado_prestamo ADD VALUE IF NOT EXISTS 'ANULADO';

/* ───────── Préstamos: transiciones válidas (0002) + anulación de un préstamo histórico ───────── */
CREATE OR REPLACE FUNCTION tg_prestamo() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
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
    -- Anular: solo un préstamo de carga histórica, vigente, con motivo y sin recibos vigentes.
    IF NOT v_ok AND OLD.status = 'DESEMBOLSADO' AND NEW.status = 'ANULADO' THEN
      IF OLD.origin <> 'IMPORTADO' THEN
        RAISE EXCEPTION 'Solo se anula un préstamo de carga histórica (% nació en el sistema)', OLD.number USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      IF NEW.closed_at IS NULL OR coalesce(btrim(NEW.closed_reason), '') = '' THEN
        RAISE EXCEPTION 'La anulación del préstamo % necesita fecha y motivo', OLD.number USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      IF EXISTS (SELECT 1 FROM receipt_allocation a JOIN receipt r ON r.id = a.receipt_id WHERE a.loan_id = NEW.id AND NOT r.reversed) THEN
        RAISE EXCEPTION 'El préstamo % tiene recibos vigentes: anúlelos antes de anular el préstamo', OLD.number USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      v_ok := true;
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

-- El plan de pagos tampoco cambia en un préstamo anulado.
CREATE OR REPLACE FUNCTION tg_plan_fijo() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
DECLARE v_loan uuid; v_status text; v_txid bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN v_loan := OLD.loan_id; ELSE v_loan := NEW.loan_id; END IF;
  SELECT status::text, created_txid INTO v_status, v_txid FROM loan WHERE id = v_loan;
  IF v_status IN ('DESEMBOLSADO', 'CANCELADO_POR_PAGO', 'ANULADO') AND v_txid <> txid_current() THEN
    RAISE EXCEPTION 'El plan de pagos de un préstamo desembolsado no se modifica' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
