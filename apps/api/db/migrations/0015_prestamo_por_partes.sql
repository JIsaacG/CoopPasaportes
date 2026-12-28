-- 0015 · Préstamo entregado por partes.
-- Decisión de la cooperativa (4-dic-2026): por falta de capital, la gerencia aprueba un préstamo (p. ej. L 80,000) pero solo
-- puede entregar una parte (L 30,000); el resto se entrega cuando haya dinero. El plazo se fija al principio y todo se calcula
-- sobre lo entregado: cada entrega suma al saldo desde su día (ese mes paga interés por días; desde el siguiente, el mes
-- completo) y la cuota de los meses que faltan se recalcula sin mover la fecha final. Solo método COOMUDH (sin gastos).
-- Cada entrega es un movimiento de solo inserción con su asiento (carga a la cartera lo entregado). La primera es la del
-- desembolso (misma fecha y cuenta). La suma de las entregas vigentes no pasa de lo aprobado. Una entrega posterior se corrige
-- con un reverso vinculado (loan_draw_reversal): solo la última, solo gerencia, con el asiento espejo y motivo. Lo que falta
-- se puede dejar de entregar (draws_closed_*), con motivo y sin vuelta atrás.
-- En la tabla real, `drawn` es lo entregado en el período (ya sumado en `closing`); una fila con una entrega vigente no se borra.

/* ───────── Entregas ───────── */
CREATE TABLE loan_draw (
  id uuid PRIMARY KEY,
  loan_id uuid NOT NULL REFERENCES loan (id),
  seq integer NOT NULL CHECK (seq > 0),
  draw_date date NOT NULL,
  -- Cuota de la tabla real en que cae la entrega (0: la del desembolso, que es el saldo inicial).
  period integer NOT NULL CHECK (period >= 0),
  amount monto NOT NULL,
  -- Interés por días de la entrega en su mes.
  interest dinero_no_neg NOT NULL DEFAULT 0,
  account_id uuid NOT NULL REFERENCES treasury_account (id),
  journal_entry_id uuid NOT NULL UNIQUE REFERENCES journal_entry (id),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (loan_id, seq),
  CONSTRAINT primera_es_el_desembolso CHECK ((seq = 1) = (period = 0)),
  CONSTRAINT primera_sin_interes CHECK (seq > 1 OR interest = 0)
);
CREATE INDEX loan_draw_loan_idx ON loan_draw (loan_id);
COMMENT ON TABLE loan_draw IS 'Entregas de un préstamo entregado por partes (decisión del 4-dic-2026). Solo inserción; se corrigen con loan_draw_reversal.';

CREATE TABLE loan_draw_reversal (
  draw_id uuid PRIMARY KEY REFERENCES loan_draw (id),
  reason text NOT NULL CHECK (length(btrim(reason)) >= 10),
  reversed_by text NOT NULL,
  reversed_at timestamptz NOT NULL DEFAULT now(),
  journal_entry_id uuid NOT NULL UNIQUE REFERENCES journal_entry (id)
);
COMMENT ON TABLE loan_draw_reversal IS 'Anulación de una entrega posterior: la última, por gerencia, con el asiento espejo del de la entrega.';

CREATE FUNCTION entrega_vigente(p_draw uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
  SELECT NOT EXISTS (SELECT 1 FROM loan_draw_reversal r WHERE r.draw_id = p_draw)
$$;

-- Coherencia de cada entrega con su préstamo y su asiento. Sin sesión (propietario: importación) no se exige que el préstamo
-- siga vigente ni abierto, porque se cargan préstamos ya terminados.
CREATE FUNCTION tg_entrega() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
DECLARE l loan%ROWTYPE; v_total numeric; v_last date; v_cartera numeric; v_caja numeric; v_session boolean := ctx_user_id() IS NOT NULL;
BEGIN
  SELECT * INTO l FROM loan WHERE id = NEW.loan_id FOR UPDATE;
  IF l.origin <> 'SISTEMA' OR l.status NOT IN ('DESEMBOLSADO', 'CANCELADO_POR_PAGO') OR (v_session AND l.status <> 'DESEMBOLSADO') THEN
    RAISE EXCEPTION 'entrega: solo un préstamo del sistema vigente se entrega por partes (% está %)', l.number, l.status USING ERRCODE = 'check_violation';
  END IF;
  IF v_session AND l.draws_closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'entrega: ya no se entrega lo que faltaba de %', l.number USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.seq <> coalesce((SELECT max(d.seq) FROM loan_draw d WHERE d.loan_id = NEW.loan_id), 0) + 1 THEN
    RAISE EXCEPTION 'entrega: las entregas de % van en orden', l.number USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.seq = 1 AND (NEW.draw_date IS DISTINCT FROM l.disbursement_date OR NEW.account_id IS DISTINCT FROM l.disbursement_account_id OR NEW.amount >= l.principal) THEN
    RAISE EXCEPTION 'entrega: la primera es el desembolso (misma fecha y cuenta) y por menos de lo aprobado' USING ERRCODE = 'check_violation';
  END IF;
  SELECT max(d.draw_date), coalesce(sum(d.amount), 0) INTO v_last, v_total FROM loan_draw d WHERE d.loan_id = NEW.loan_id AND entrega_vigente(d.id);
  IF NEW.draw_date < v_last THEN
    RAISE EXCEPTION 'entrega: no puede ser anterior a la última entrega (%)', v_last USING ERRCODE = 'check_violation';
  END IF;
  IF v_total + NEW.amount > l.principal THEN
    RAISE EXCEPTION 'entrega: lo entregado (%) no puede pasar de lo aprobado (%)', v_total + NEW.amount, l.principal USING ERRCODE = 'check_violation';
  END IF;
  -- El asiento carga a la cartera exactamente lo entregado; en las posteriores, sale todo de la cuenta indicada (en la
  -- primera, lo que sale es lo entregado menos lo que cancela de préstamos refinanciados).
  SELECT coalesce(sum(j.debit), 0) INTO v_cartera FROM journal_line j WHERE j.entry_id = NEW.journal_entry_id AND j.account = 'CARTERA_CREDITOS';
  SELECT coalesce(sum(j.credit - j.debit), 0) INTO v_caja FROM journal_line j JOIN treasury_account t ON j.account = 'TESORERIA:' || t.code
    WHERE j.entry_id = NEW.journal_entry_id AND t.id = NEW.account_id;
  IF v_cartera <> NEW.amount OR (NEW.seq > 1 AND v_caja <> NEW.amount) OR v_caja > NEW.amount THEN
    RAISE EXCEPTION 'entrega: el asiento debe cargar a la cartera lo entregado y sacarlo de la cuenta indicada' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER coherente BEFORE INSERT ON loan_draw FOR EACH ROW EXECUTE FUNCTION tg_entrega();
CREATE TRIGGER solo_insercion BEFORE UPDATE OR DELETE ON loan_draw FOR EACH ROW EXECUTE FUNCTION tg_solo_insercion();
CREATE TRIGGER solo_insercion_truncate BEFORE TRUNCATE ON loan_draw FOR EACH STATEMENT EXECUTE FUNCTION tg_solo_insercion();

-- Solo la última entrega vigente, nunca la del desembolso, con el asiento espejo del suyo; en una sesión, solo gerencia.
CREATE FUNCTION tg_reverso_entrega() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
DECLARE d loan_draw%ROWTYPE; v_reverses uuid;
BEGIN
  SELECT * INTO d FROM loan_draw WHERE id = NEW.draw_id;
  IF ctx_user_id() IS NOT NULL AND ctx_role() IS DISTINCT FROM 'GERENTE' THEN
    RAISE EXCEPTION 'reverso_entrega: solo gerencia anula una entrega' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF d.seq = 1 THEN
    RAISE EXCEPTION 'reverso_entrega: la primera entrega es el desembolso; no se anula así' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM loan_draw x WHERE x.loan_id = d.loan_id AND x.seq > d.seq AND entrega_vigente(x.id)) THEN
    RAISE EXCEPTION 'reverso_entrega: solo se anula la última entrega' USING ERRCODE = 'check_violation';
  END IF;
  SELECT e.reverses_entry_id INTO v_reverses FROM journal_entry e WHERE e.id = NEW.journal_entry_id;
  IF v_reverses IS DISTINCT FROM d.journal_entry_id THEN
    RAISE EXCEPTION 'reverso_entrega: el asiento debe ser el espejo del de la entrega' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER coherente BEFORE INSERT ON loan_draw_reversal FOR EACH ROW EXECUTE FUNCTION tg_reverso_entrega();
CREATE TRIGGER solo_insercion BEFORE UPDATE OR DELETE ON loan_draw_reversal FOR EACH ROW EXECUTE FUNCTION tg_solo_insercion();
CREATE TRIGGER solo_insercion_truncate BEFORE TRUNCATE ON loan_draw_reversal FOR EACH STATEMENT EXECUTE FUNCTION tg_solo_insercion();

/* ───────── Dejar de entregar lo que falta ───────── */
ALTER TABLE loan ADD COLUMN draws_closed_at timestamptz, ADD COLUMN draws_closed_by text, ADD COLUMN draws_closed_reason text;
ALTER TABLE loan ADD CONSTRAINT entregas_cerradas_con_motivo CHECK (
  (draws_closed_at IS NULL AND draws_closed_by IS NULL AND draws_closed_reason IS NULL)
  OR (draws_closed_at IS NOT NULL AND draws_closed_by IS NOT NULL AND length(btrim(draws_closed_reason)) >= 10
      AND status IN ('DESEMBOLSADO', 'CANCELADO_POR_PAGO')));

CREATE FUNCTION tg_entregas_cerradas() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
BEGIN
  IF (NEW.draws_closed_at, NEW.draws_closed_by, NEW.draws_closed_reason) IS NOT DISTINCT FROM (OLD.draws_closed_at, OLD.draws_closed_by, OLD.draws_closed_reason) THEN
    RETURN NEW;
  END IF;
  IF OLD.draws_closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'entregas_cerradas: lo que se dejó de entregar de % no se reabre ni se cambia', OLD.number USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM loan_draw d WHERE d.loan_id = NEW.id) OR NEW.status <> 'DESEMBOLSADO' THEN
    RAISE EXCEPTION 'entregas_cerradas: solo en un préstamo vigente entregado por partes' USING ERRCODE = 'check_violation';
  END IF;
  IF ctx_user_id() IS NOT NULL AND NEW.draws_closed_by IS DISTINCT FROM ctx_user_id()::text THEN
    RAISE EXCEPTION 'entregas_cerradas: queda a nombre de quien lo decide' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER entregas_cerradas BEFORE UPDATE OF draws_closed_at, draws_closed_by, draws_closed_reason ON loan FOR EACH ROW EXECUTE FUNCTION tg_entregas_cerradas();

/* ───────── Tabla real: lo entregado en el período ───────── */
ALTER TABLE loan_ledger_line ADD COLUMN drawn dinero_no_neg NOT NULL DEFAULT 0;

CREATE FUNCTION tg_linea_con_entrega() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coomudh, pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM loan_draw d WHERE d.loan_id = OLD.loan_id AND d.period = OLD.n AND entrega_vigente(d.id)) THEN
    RAISE EXCEPTION 'La fila % de la tabla real tiene una entrega vigente: no se borra', OLD.n USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER linea_con_entrega BEFORE DELETE ON loan_ledger_line FOR EACH ROW EXECUTE FUNCTION tg_linea_con_entrega();

/* ───────── Conciliación: la cartera es lo entregado menos lo abonado a capital ───────── */
CREATE OR REPLACE VIEW reconciliation WITH (security_barrier, security_invoker) AS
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
         (SELECT coalesce(sum(coalesce((SELECT sum(d.amount) FROM loan_draw d WHERE d.loan_id = l.id AND entrega_vigente(d.id)), l.principal) - l.paid_capital), 0)
            FROM loan l WHERE l.status = 'DESEMBOLSADO'),
         (SELECT coalesce(sum(debit - credit), 0) FROM journal_line WHERE account = 'CARTERA_CREDITOS');
COMMENT ON VIEW reconciliation IS 'Diferencia distinta de cero = conciliación pendiente. Revisar en cada respaldo y cierre.';

/* ───────── Revisión de movimientos: las entregas también se revisan ───────── */
CREATE OR REPLACE FUNCTION es_movimiento(p_action text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT p_action IN ('loan.request', 'loan.approve.first', 'loan.approve', 'loan.reject', 'loan.disburse', 'receipt.create', 'receipt.reverse',
    'savings.withdraw', 'member.liquidate', 'account.transfer', 'account.merge', 'loan.draw', 'loan.draw_reverse', 'loan.draws_close')
$$;

/* ───────── Privilegios y RLS ───────── */
ALTER TABLE loan_draw ENABLE ROW LEVEL SECURITY;
ALTER TABLE loan_draw_reversal ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON loan_draw, loan_draw_reversal TO coomudh_app;
GRANT SELECT ON loan_draw, loan_draw_reversal TO coomudh_lectura;
GRANT EXECUTE ON FUNCTION entrega_vigente(uuid) TO coomudh_app, coomudh_lectura;

-- Las ve quien ve el préstamo (el socio, las suyas). Entrega el personal que opera el producto, a su propio nombre.
CREATE POLICY ver ON loan_draw FOR SELECT TO coomudh_app USING (EXISTS (SELECT 1 FROM loan l WHERE l.id = loan_id));
CREATE POLICY crear ON loan_draw FOR INSERT TO coomudh_app
  WITH CHECK ((SELECT ctx_staff_write()) AND ctx_loan_ok(loan_id) AND created_by = (SELECT ctx_user_id())::text);
CREATE POLICY lectura_auditor ON loan_draw FOR SELECT TO coomudh_lectura USING (true);

CREATE POLICY ver ON loan_draw_reversal FOR SELECT TO coomudh_app USING (EXISTS (SELECT 1 FROM loan_draw d WHERE d.id = draw_id));
CREATE POLICY crear ON loan_draw_reversal FOR INSERT TO coomudh_app
  WITH CHECK ((SELECT ctx_approver()) AND reversed_by = (SELECT ctx_user_id())::text AND EXISTS (SELECT 1 FROM loan_draw d WHERE d.id = draw_id AND ctx_loan_ok(d.loan_id)));
CREATE POLICY lectura_auditor ON loan_draw_reversal FOR SELECT TO coomudh_lectura USING (true);
