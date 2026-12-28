-- 0009 · Tabla real: se puede quitar una fila cuyos pagos fueron todos anulados.
-- Al anular un recibo de un préstamo COOPASAPORTES, los meses del final que quedan sin pagos salen de la tabla real (se vuelven a
-- calcular cuando haga falta) y el interés que se les había capitalizado se reversa. Así un pago histórico se puede volver a
-- registrar en la cuota que indicó la cooperativa (17-nov-2026). La regla de 0005 miraba el monto pagado de la fila, que
-- sigue guardado mientras se borra: ahora mira los pagos. Una fila importada con pagos (libro anterior) nunca se borra.

CREATE OR REPLACE FUNCTION tg_linea_sin_pagos() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM loan_payment p WHERE p.loan_id = OLD.loan_id AND p.ledger_n >= OLD.n AND p.reversal_receipt_id IS NULL) THEN
    RAISE EXCEPTION 'La fila % del préstamo tiene pagos vigentes: no se borra', OLD.n USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.paid <> 0 AND (OLD.source = 'IMPORTADO' OR NOT EXISTS (
       SELECT 1 FROM loan_payment p WHERE p.loan_id = OLD.loan_id AND p.ledger_n = OLD.n AND p.reversal_receipt_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'La fila % del préstamo tiene pagos que no se anularon: no se borra', OLD.n USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN OLD;
END $$;
