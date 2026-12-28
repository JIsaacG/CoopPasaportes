-- 0013 · Sobrante de pago a favor de la cooperativa.
-- Decisión del usuario (23-nov-2026): cuando alguien entrega un poco más de lo que debe para cancelar un préstamo (p. ej. debe
-- L 484.60 y entrega L 485.00), los centavos quedan a favor de la cooperativa como ingreso, que cuenta para la utilidad del
-- período. Solo se acepta un sobrante MENOR DE L 1.00: de ahí en adelante el cobro se rechaza como antes (un error de digitación
-- no puede quedarse como ingreso). El recibo lleva un renglón SURPLUS ligado al préstamo; el asiento lo abona a una cuenta de
-- ingreso propia. Al anular el recibo, su asiento espejo devuelve también el sobrante.

-- El valor nuevo no puede usarse como enum en la misma transacción: la restricción compara el texto.
ALTER TYPE componente_pago ADD VALUE IF NOT EXISTS 'SURPLUS';

INSERT INTO ledger_account (code, name, kind) VALUES ('INGRESO_SOBRANTES_DE_PAGO', 'Otros ingresos: sobrantes de pago', 'INGRESO')
  ON CONFLICT (code) DO NOTHING;

ALTER TABLE receipt_allocation ADD CONSTRAINT sobrante_de_prestamo
  CHECK (component::text <> 'SURPLUS' OR (loan_id IS NOT NULL AND obligation_id IS NULL AND period IS NULL AND amount < 1.00));
