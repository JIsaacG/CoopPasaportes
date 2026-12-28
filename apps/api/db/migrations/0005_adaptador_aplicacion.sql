-- 0005 · Ajustes para que la aplicación lea y escriba en estas tablas (adaptador de la fase 1).
-- Reglas: docs/seguridad/BASE_DE_DATOS.md §5.

/* ───────── Versión de los datos (caché de lecturas del servidor) ───────── */
-- Cambia con cada comando confirmado: todo comando inserta un evento y event es de solo inserción. Solo con sesión válida.
CREATE FUNCTION data_version() RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
  SELECT CASE WHEN ctx_user_id() IS NULL THEN NULL ELSE (SELECT count(*) FROM event) END
$$;
GRANT EXECUTE ON FUNCTION data_version() TO coopasaportes_app;

/* ───────── Índice ciego del RTN ───────── */
-- HMAC del RTN normalizado (como doc_key): detecta duplicados sin guardar el número en claro (el número va cifrado en member_pii).
ALTER TABLE member ADD COLUMN rtn_key text CHECK (rtn_key IS NULL OR length(rtn_key) BETWEEN 3 AND 128);
CREATE UNIQUE INDEX member_rtn_key_uq ON member (rtn_key) WHERE rtn_key IS NOT NULL;

/* ───────── Dividendo de una liquidación ───────── */
-- Al liquidar a un socio se le reconoce el interés del período en curso sin que exista todavía un cierre. Un dividendo
-- del sistema sigue necesitando justificación: un cierre o el evento de liquidación del mismo comando.
ALTER TABLE savings_move DROP CONSTRAINT dividendo_de_un_cierre;
CREATE FUNCTION tg_dividendo_justificado() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
BEGIN
  IF NEW.kind = 'DIVIDENDO' AND NEW.closing_id IS NULL AND NEW.source <> 'IMPORTADO'
     AND NOT EXISTS (SELECT 1 FROM event e WHERE e.id = NEW.command_id AND e.type = 'member.liquidated') THEN
    RAISE EXCEPTION 'Un dividendo solo sale de un cierre o de la liquidación del socio' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dividendo_justificado BEFORE INSERT ON savings_move FOR EACH ROW EXECUTE FUNCTION tg_dividendo_justificado();

/* ───────── Tabla real del préstamo: recorte al anular un pago ───────── */
-- Al anular el último pago de un préstamo COOPASAPORTES, las filas posteriores (meses sin pago, calculados sobre el saldo que
-- dejaba ese pago) dejan de valer y se recalculan. Solo se borran filas sin pagos vigentes; cada borrado queda en row_history.
DROP TRIGGER sin_borrado ON loan_ledger_line;
CREATE FUNCTION tg_linea_sin_pagos() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
BEGIN
  IF OLD.paid <> 0 OR EXISTS (SELECT 1 FROM loan_payment p WHERE p.loan_id = OLD.loan_id AND p.ledger_n >= OLD.n AND p.reversal_receipt_id IS NULL) THEN
    RAISE EXCEPTION 'La fila % del préstamo tiene pagos vigentes: no se borra', OLD.n USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER linea_sin_pagos BEFORE DELETE ON loan_ledger_line FOR EACH ROW EXECUTE FUNCTION tg_linea_sin_pagos();
GRANT DELETE ON loan_ledger_line TO coopasaportes_app;
CREATE POLICY borrar ON loan_ledger_line FOR DELETE TO coopasaportes_app USING ((SELECT ctx_staff_write()) AND ctx_loan_ok(loan_id));

/* ───────── Referencias de adjuntos ───────── */
-- La expresión de 0001 ({9,299}) supera el máximo de repeticiones de las expresiones regulares de PostgreSQL (255):
-- todo INSERT de un expediente o comprobante fallaba. Mismo formato, con el largo verificado aparte.
ALTER TABLE member_document DROP CONSTRAINT member_document_object_key_check;
ALTER TABLE member_document ADD CONSTRAINT member_document_object_key_check
  CHECK (object_key ~ '^[a-z0-9][a-z0-9/_.-]+$' AND length(object_key) BETWEEN 10 AND 300);
ALTER TABLE receipt_proof DROP CONSTRAINT receipt_proof_object_key_check;
ALTER TABLE receipt_proof ADD CONSTRAINT receipt_proof_object_key_check
  CHECK (object_key ~ '^[a-z0-9][a-z0-9/_.-]+$' AND length(object_key) BETWEEN 10 AND 300);

/* ───────── Recordatorios de pago por correo ───────── */
-- La tarea automática (rol SISTEMA; su sesión solo la abre la API desde la ruta del cron, protegida con CRON_SECRET) necesita
-- el correo del socio para avisarle de su cuota. Lee los datos personales como gerencia y caja; no administra usuarios ni aprueba.
CREATE OR REPLACE FUNCTION ctx_pii_read() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
  SELECT coalesce(ctx_role() IN ('GERENTE', 'OPERADOR', 'SISTEMA'), false) AND ctx_mfa_ok()
$$;
