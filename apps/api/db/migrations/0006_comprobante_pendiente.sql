-- 0006 · Comprobante pendiente de subsanar.
-- Decisión de la cooperativa (11-nov-2026): en la carga histórica del ahorro navideño, un depósito cuyo comprobante no está
-- a mano se registra igual (lo hace gerencia, no caja), marcado como pendiente y con el motivo; el comprobante se adjunta
-- después como una fila de receipt_proof. La marca no se borra ni se cambia: queda como constancia de que el comprobante
-- llegó tarde. Un recibo está pendiente mientras tenga marca y no tenga fila en receipt_proof.

CREATE TABLE receipt_proof_pending (
  receipt_id uuid PRIMARY KEY REFERENCES receipt (id),
  reason text NOT NULL CONSTRAINT motivo_del_pendiente CHECK (length(btrim(reason)) BETWEEN 3 AND 300),
  marked_by text NOT NULL,
  marked_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE receipt_proof_pending IS 'Cobros registrados sin comprobante, con el motivo; se subsanan agregando la fila de receipt_proof (decisión del 11-nov-2026).';

CREATE TRIGGER solo_insercion BEFORE UPDATE OR DELETE ON receipt_proof_pending FOR EACH ROW EXECUTE FUNCTION tg_solo_insercion();
CREATE TRIGGER solo_insercion_truncate BEFORE TRUNCATE ON receipt_proof_pending FOR EACH STATEMENT EXECUTE FUNCTION tg_solo_insercion();

ALTER TABLE receipt_proof_pending ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON receipt_proof_pending TO coopasaportes_app;
GRANT SELECT ON receipt_proof_pending TO coopasaportes_lectura;
CREATE POLICY ver ON receipt_proof_pending FOR SELECT TO coopasaportes_app USING (EXISTS (SELECT 1 FROM receipt r WHERE r.id = receipt_id));
-- Solo quien aprueba (gerencia) marca un cobro como pendiente; caja siempre adjunta el comprobante.
CREATE POLICY crear ON receipt_proof_pending FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_staff_write()) AND (SELECT ctx_approver()));
CREATE POLICY lectura_auditor ON receipt_proof_pending FOR SELECT TO coopasaportes_lectura USING (true);
