-- 0014 · Excedente de un pago histórico registrado tal cual se pagó.
-- Decisión del usuario (25-nov-2026, al subsanar PR-2026-0002): en los préstamos anteriores al sistema, el último pago se
-- registra por lo que la persona entregó de verdad aunque pase de lo que debía; lo pagado de más queda en el recibo como
-- sobrante a favor de la cooperativa (renglón SURPLUS, asiento a INGRESO_SOBRANTES_DE_PAGO), en la fila de la cuota que
-- indicó la cooperativa. Fuera de eso sigue la regla de 0013: solo menos de L 1.00 y sin cuota.
-- El sobrante histórico se distingue por llevar la cuota (period). Solo en préstamos IMPORTADO y, en una sesión de la
-- aplicación, solo gerencia (el servidor ya lo exige: esta es la defensa adicional).

ALTER TABLE receipt_allocation DROP CONSTRAINT sobrante_de_prestamo;
ALTER TABLE receipt_allocation ADD CONSTRAINT sobrante_de_prestamo
  CHECK (component::text <> 'SURPLUS' OR (loan_id IS NOT NULL AND obligation_id IS NULL AND (period IS NOT NULL OR amount < 1.00)));

CREATE FUNCTION tg_sobrante_historico() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
BEGIN
  IF NEW.component::text <> 'SURPLUS' OR NEW.period IS NULL THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM loan l WHERE l.id = NEW.loan_id AND l.origin = 'IMPORTADO') THEN
    RAISE EXCEPTION 'sobrante_historico: un sobrante con cuota solo se registra en un préstamo anterior al sistema' USING ERRCODE = 'check_violation';
  END IF;
  IF ctx_user_id() IS NOT NULL AND ctx_role() IS DISTINCT FROM 'GERENTE' THEN
    RAISE EXCEPTION 'sobrante_historico: solo gerencia registra el excedente de un pago histórico' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sobrante_historico BEFORE INSERT ON receipt_allocation FOR EACH ROW EXECUTE FUNCTION tg_sobrante_historico();
