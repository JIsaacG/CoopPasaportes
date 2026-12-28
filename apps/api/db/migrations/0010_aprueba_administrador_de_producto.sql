-- 0010 · El administrador de un producto aprueba los préstamos de su producto.
-- Decisión de la cooperativa (18-nov-2026), cambia la de 0004 (aprobaba solo el administrador general): la cuenta de un
-- producto (OPERADOR con alcance: Cuenta General, SPIN OFF o Navideño) aprueba los préstamos de su producto. Se mantiene:
-- quien solicita un crédito no lo aprueba (aprobacion_separada), la caja sin alcance no aprueba, y la aprobación es un
-- movimiento que revisa otra persona (movement_review). Anular recibos, cierres y la caja siguen siendo de gerencia.

CREATE FUNCTION ctx_loan_approver(p_loan uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
  SELECT (ctx_approver() OR (coalesce(ctx_role() = 'OPERADOR' AND cardinality(ctx_product_scope()) > 0, false) AND ctx_mfa_ok()))
     AND ctx_loan_ok(p_loan)
$$;
REVOKE ALL ON FUNCTION ctx_loan_approver(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ctx_loan_approver(uuid) TO coopasaportes_app;

DROP POLICY crear ON loan_approval;
CREATE POLICY crear ON loan_approval FOR INSERT TO coopasaportes_app
  WITH CHECK (approver = (SELECT ctx_user_id())::text AND ctx_loan_approver(loan_id));
