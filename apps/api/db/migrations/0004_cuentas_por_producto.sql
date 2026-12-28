-- 0004 · Cuentas por producto (SPIN OFF, Préstamo General, Ahorro Navideño), administrador general y revisión de movimientos.
-- Decisión de la cooperativa (2-nov-2026): cada cuenta registra solicitudes, cobros y desembolsos de su producto; aprueba el
-- administrador general, que además administra usuarios. Riesgo aceptado y control compensatorio: ver el comentario de app_user.

/* ───────── Alcance por producto ───────── */
ALTER TABLE app_user ADD COLUMN product_scope codigo_producto[] NOT NULL DEFAULT '{}';
ALTER TABLE app_user ADD CONSTRAINT socio_sin_alcance CHECK (role <> 'SOCIO' OR cardinality(product_scope) = 0);
GRANT SELECT (product_scope), INSERT (product_scope), UPDATE (product_scope) ON app_user TO coomudh_app;

ALTER TABLE app_user DROP CONSTRAINT app_user_extra_permissions_check;
ALTER TABLE app_user ADD CONSTRAINT permisos_conocidos CHECK (extra_permissions <@ ARRAY[
  'members.read', 'members.write', 'members.activate', 'contributions.write', 'receipts.write',
  'loans.read', 'loans.request', 'loans.approve', 'loans.disburse', 'products.read', 'products.write', 'products.approve',
  'settings.write', 'treasury.read', 'treasury.write', 'reports.read', 'audit.read', 'users.manage', 'backup.read',
  'reverse.write', 'movements.review', 'self.read']::text[]);

/* ───────── Administrador general: riesgo aceptado ───────── */
ALTER TABLE app_user DROP CONSTRAINT admin_tecnico_separado;
-- Solo gerencia puede sumar la administración de usuarios; caja, consulta y procesos automáticos nunca.
ALTER TABLE app_user ADD CONSTRAINT solo_gerencia_combina_admin CHECK (NOT (role IN ('OPERADOR', 'CONSULTA', 'SISTEMA') AND 'users.manage' = ANY (extra_permissions)));
COMMENT ON TABLE app_user IS 'Riesgo aceptado (2-nov-2026): el administrador general (GERENTE + users.manage) aprueba y administra usuarios, contra la separación de funciones de los requisitos. Control compensatorio: bitácora encadenada, historial de cambios y revisión independiente de sus movimientos (movement_review prohíbe revisar lo propio; los revisa el rol CONSULTA).';

/* ───────── Contexto: productos que opera la sesión ───────── */
CREATE FUNCTION ctx_product_scope() RETURNS codigo_producto[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
  SELECT u.product_scope FROM ctx_session() s JOIN app_user u ON u.id = s.user_id
$$;
-- Sin alcance (lista vacía) opera todos los productos.
CREATE FUNCTION ctx_product_ok(p codigo_producto) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
  SELECT coalesce((SELECT cardinality(sc) = 0 OR p = ANY (sc) FROM ctx_product_scope() sc), false)
$$;
CREATE FUNCTION ctx_loan_ok(p_loan uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
  SELECT coalesce((SELECT ctx_product_ok(l.product_code) FROM loan l WHERE l.id = p_loan), false)
$$;
CREATE FUNCTION ctx_reviewer() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
  SELECT coalesce((SELECT s.role IN ('GERENTE', 'CONSULTA') OR 'movements.review' = ANY (s.extra_permissions) FROM ctx_session() s), false) AND ctx_mfa_ok()
$$;
GRANT EXECUTE ON FUNCTION ctx_product_scope(), ctx_product_ok(codigo_producto), ctx_loan_ok(uuid), ctx_reviewer() TO coomudh_app;

/* ───────── RLS: cada cuenta escribe solo en su producto ───────── */
DROP POLICY crear ON loan;
DROP POLICY cambiar ON loan;
CREATE POLICY crear ON loan FOR INSERT TO coomudh_app WITH CHECK ((SELECT ctx_staff_write()) AND ctx_product_ok(product_code));
CREATE POLICY cambiar ON loan FOR UPDATE TO coomudh_app USING ((SELECT ctx_staff_write()) AND ctx_product_ok(product_code))
  WITH CHECK ((SELECT ctx_staff_write()) AND ctx_product_ok(product_code));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['loan_schedule_row', 'loan_ledger_line', 'loan_exception', 'loan_refinance', 'loan_payment'] LOOP
    EXECUTE format('DROP POLICY crear ON %I', t);
    EXECUTE format('CREATE POLICY crear ON %I FOR INSERT TO coomudh_app WITH CHECK ((SELECT ctx_staff_write()) AND ctx_loan_ok(loan_id))', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['loan_schedule_row', 'loan_ledger_line'] LOOP
    EXECUTE format('DROP POLICY cambiar ON %I', t);
    EXECUTE format('CREATE POLICY cambiar ON %I FOR UPDATE TO coomudh_app USING ((SELECT ctx_staff_write()) AND ctx_loan_ok(loan_id)) WITH CHECK ((SELECT ctx_staff_write()) AND ctx_loan_ok(loan_id))', t);
  END LOOP;
END $$;
DROP POLICY borrar ON loan_schedule_row;
CREATE POLICY borrar ON loan_schedule_row FOR DELETE TO coomudh_app USING ((SELECT ctx_staff_write()) AND ctx_loan_ok(loan_id));
DROP POLICY crear ON loan_approval;
CREATE POLICY crear ON loan_approval FOR INSERT TO coomudh_app WITH CHECK ((SELECT ctx_approver()) AND approver = (SELECT ctx_user_id())::text AND ctx_loan_ok(loan_id));

-- Cobros: cada línea según su producto (las aportaciones son de la Cuenta General).
DROP POLICY crear ON receipt_allocation;
CREATE POLICY crear ON receipt_allocation FOR INSERT TO coomudh_app WITH CHECK ((SELECT ctx_staff_write()) AND CASE
  WHEN loan_id IS NOT NULL THEN ctx_loan_ok(loan_id)
  WHEN component = 'NAVIDENO' THEN ctx_product_ok('NAVIDENO')
  ELSE ctx_product_ok('NORMAL') END);

-- Ahorro: aportaciones con la Cuenta General, navideño con Ahorro Navideño; dividendos solo cuentas sin alcance.
DROP POLICY crear ON savings_move;
CREATE POLICY crear ON savings_move FOR INSERT TO coomudh_app WITH CHECK ((SELECT ctx_staff_write()) AND CASE kind
  WHEN 'NAVIDENO' THEN ctx_product_ok('NAVIDENO')
  WHEN 'RETIRO_NAVIDENO' THEN ctx_product_ok('NAVIDENO')
  WHEN 'DIVIDENDO' THEN cardinality((SELECT ctx_product_scope())) = 0
  ELSE ctx_product_ok('NORMAL') END);

/* ───────── Revisión de movimientos (control compensatorio) ───────── */
CREATE FUNCTION es_movimiento(p_action text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT p_action IN ('loan.request', 'loan.approve.first', 'loan.approve', 'loan.reject', 'loan.disburse', 'receipt.create', 'receipt.reverse',
    'savings.withdraw', 'member.liquidate', 'account.transfer', 'account.merge')
$$;

CREATE TABLE movement_review (
  audit_id uuid PRIMARY KEY REFERENCES audit_log (id),
  reviewed_by uuid NOT NULL REFERENCES app_user (id),
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500)
);

-- El revisor y la hora salen de la sesión; nadie revisa lo que hizo él mismo.
CREATE FUNCTION tg_revision_movimiento() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
DECLARE a audit_log;
BEGIN
  IF ctx_user_id() IS NOT NULL THEN
    NEW.reviewed_by := ctx_user_id();
    NEW.reviewed_at := now();
  END IF;
  SELECT * INTO a FROM audit_log WHERE id = NEW.audit_id;
  IF NOT es_movimiento(a.action) THEN
    RAISE EXCEPTION 'El registro % no es un movimiento revisable (%)', NEW.audit_id, a.action USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF a.actor_user_id = NEW.reviewed_by THEN
    RAISE EXCEPTION 'Nadie revisa sus propios movimientos: debe hacerlo otra persona' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER revision_movimiento BEFORE INSERT ON movement_review FOR EACH ROW EXECUTE FUNCTION tg_revision_movimiento();
CREATE TRIGGER solo_insercion BEFORE UPDATE OR DELETE ON movement_review FOR EACH ROW EXECUTE FUNCTION tg_solo_insercion();
CREATE TRIGGER solo_insercion_truncate BEFORE TRUNCATE ON movement_review FOR EACH STATEMENT EXECUTE FUNCTION tg_solo_insercion();

ALTER TABLE movement_review ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON movement_review TO coomudh_app;
GRANT SELECT ON movement_review TO coomudh_lectura;
CREATE POLICY ver ON movement_review FOR SELECT TO coomudh_app USING ((SELECT ctx_reviewer()) OR (SELECT ctx_auditor()));
CREATE POLICY crear ON movement_review FOR INSERT TO coomudh_app WITH CHECK ((SELECT ctx_reviewer()));
CREATE POLICY lectura_auditor ON movement_review FOR SELECT TO coomudh_lectura USING (true);
