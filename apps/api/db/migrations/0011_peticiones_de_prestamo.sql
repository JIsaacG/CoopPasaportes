-- 0011 · Peticiones de préstamo desde el portal del socio.
-- Decisión de la cooperativa (19-nov-2026): el socio pide un préstamo desde su portal (tipo de préstamo, monto, plazo y para
-- qué). La petición NO es la solicitud formal: no reserva garantía ni dinero. La revisa la cuenta que opera ese producto (o
-- gerencia): la registra como solicitud o la rechaza con un motivo que el socio ve. La solicitud que nace de una petición queda
-- a nombre del socio (requested_by), así la administración del producto la puede aprobar sin aprobar algo que ella misma pidió.
-- Para que nadie use eso para aprobarse a sí mismo, desde ahora el solicitante de un préstamo del sistema es siempre la sesión
-- que lo registra, salvo que lo respalde una petición abierta del mismo socio, del mismo producto y por un monto igual o mayor.
-- La petición y su decisión son de solo inserción: una decisión por petición, sin cambios ni borrados.

/* ───────── Petición del socio ───────── */
CREATE TABLE loan_request (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member (id),
  product_version_id uuid NOT NULL REFERENCES product_version (id),
  product_code codigo_producto NOT NULL,
  amount monto NOT NULL,
  installments integer NOT NULL CHECK (installments BETWEEN 1 AND 600),
  purpose text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 3 AND 300),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  requested_by uuid NOT NULL REFERENCES app_user (id),
  requested_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX loan_request_member_idx ON loan_request (member_id);
COMMENT ON TABLE loan_request IS 'Préstamos que el socio pide desde su portal; no son solicitudes hasta que la administración del producto las registra (decisión del 19-nov-2026).';

-- El producto es el de esa versión y quien pide es la cuenta de socio vinculada a ese afiliado.
CREATE FUNCTION tg_peticion_coherente() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM product_version p WHERE p.id = NEW.product_version_id AND p.product_code = NEW.product_code) THEN
    RAISE EXCEPTION 'La petición debe ser del producto de esa versión' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.requested_by AND u.role = 'SOCIO' AND u.member_id = NEW.member_id) THEN
    RAISE EXCEPTION 'Una petición de préstamo la hace la cuenta de socio del propio afiliado' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER coherente BEFORE INSERT ON loan_request FOR EACH ROW EXECUTE FUNCTION tg_peticion_coherente();
CREATE TRIGGER solo_insercion BEFORE UPDATE OR DELETE ON loan_request FOR EACH ROW EXECUTE FUNCTION tg_solo_insercion();
CREATE TRIGGER solo_insercion_truncate BEFORE TRUNCATE ON loan_request FOR EACH STATEMENT EXECUTE FUNCTION tg_solo_insercion();

/* ───────── Decisión de la administración ───────── */
CREATE TABLE loan_request_decision (
  request_id uuid PRIMARY KEY REFERENCES loan_request (id),
  status text NOT NULL CONSTRAINT estado_de_la_peticion CHECK (status IN ('REGISTRADA', 'RECHAZADA')),
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 300),
  loan_id uuid UNIQUE REFERENCES loan (id),
  decided_by uuid NOT NULL REFERENCES app_user (id),
  decided_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT registrada_con_prestamo CHECK (status <> 'REGISTRADA' OR loan_id IS NOT NULL),
  CONSTRAINT rechazada_con_motivo CHECK (status <> 'RECHAZADA' OR (loan_id IS NULL AND length(btrim(reason)) >= 3))
);
COMMENT ON TABLE loan_request_decision IS 'Registro como solicitud (con el préstamo) o rechazo (con motivo) de una petición del portal. Una por petición, de solo inserción.';

-- La solicitud registrada corresponde a la petición: mismo afiliado, mismo tipo de préstamo, monto no mayor y el socio como solicitante.
CREATE FUNCTION tg_decision_peticion_coherente() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
DECLARE p loan_request%ROWTYPE; l loan%ROWTYPE;
BEGIN
  IF NEW.loan_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO p FROM loan_request WHERE id = NEW.request_id;
  SELECT * INTO l FROM loan WHERE id = NEW.loan_id;
  IF l.member_id IS DISTINCT FROM p.member_id OR l.product_code IS DISTINCT FROM p.product_code OR l.principal > p.amount
     OR l.requested_by IS DISTINCT FROM p.requested_by::text OR l.origin <> 'SISTEMA' THEN
    RAISE EXCEPTION 'La solicitud registrada no corresponde a la petición (afiliado, producto, monto o solicitante)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER coherente BEFORE INSERT ON loan_request_decision FOR EACH ROW EXECUTE FUNCTION tg_decision_peticion_coherente();
CREATE TRIGGER solo_insercion BEFORE UPDATE OR DELETE ON loan_request_decision FOR EACH ROW EXECUTE FUNCTION tg_solo_insercion();
CREATE TRIGGER solo_insercion_truncate BEFORE TRUNCATE ON loan_request_decision FOR EACH STATEMENT EXECUTE FUNCTION tg_solo_insercion();

/* ───────── Solicitante de un préstamo ───────── */
-- En una sesión de la aplicación, el solicitante de un préstamo del sistema es quien lo registra, salvo que lo respalde una
-- petición abierta del socio (sin decisión, mismo afiliado y producto, monto igual o mayor). El propietario (migraciones e
-- importación) no tiene sesión y no pasa por aquí. El solicitante no cambia después.
CREATE FUNCTION tg_solicitante_del_prestamo() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
DECLARE yo uuid := ctx_user_id();
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.requested_by IS DISTINCT FROM OLD.requested_by THEN
      RAISE EXCEPTION 'El solicitante de un préstamo no se cambia' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF yo IS NULL OR NEW.origin <> 'SISTEMA' OR NEW.requested_by IS NOT DISTINCT FROM yo::text THEN RETURN NEW; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM loan_request r
    WHERE r.requested_by::text = NEW.requested_by AND r.member_id = NEW.member_id AND r.product_code = NEW.product_code AND r.amount >= NEW.principal
      AND NOT EXISTS (SELECT 1 FROM loan_request_decision d WHERE d.request_id = r.id)) THEN
    RAISE EXCEPTION 'El préstamo debe quedar a nombre de quien lo registra, o del socio que lo pidió desde su portal' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER solicitante BEFORE INSERT OR UPDATE OF requested_by ON loan FOR EACH ROW EXECUTE FUNCTION tg_solicitante_del_prestamo();

/* ───────── Privilegios y RLS ───────── */
ALTER TABLE loan_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE loan_request_decision ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON loan_request, loan_request_decision TO coopasaportes_app;
GRANT SELECT ON loan_request, loan_request_decision TO coopasaportes_lectura;

-- El socio ve las suyas; el personal, todas (la bandeja de cada cuenta filtra por su producto en el servidor).
CREATE POLICY ver ON loan_request FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_read()) OR member_id = (SELECT ctx_member_id()));
-- Solo el propio socio pide, a su nombre y desde su sesión: el personal registra la solicitud directamente.
CREATE POLICY crear ON loan_request FOR INSERT TO coopasaportes_app
  WITH CHECK ((SELECT ctx_role()) = 'SOCIO' AND member_id = (SELECT ctx_member_id()) AND requested_by = (SELECT ctx_user_id()));
CREATE POLICY lectura_auditor ON loan_request FOR SELECT TO coopasaportes_lectura USING (true);

CREATE POLICY ver ON loan_request_decision FOR SELECT TO coopasaportes_app USING (EXISTS (SELECT 1 FROM loan_request r WHERE r.id = request_id));
-- Decide el personal que opera el producto de la petición (o una cuenta sin alcance), a su propio nombre.
CREATE POLICY crear ON loan_request_decision FOR INSERT TO coopasaportes_app
  WITH CHECK ((SELECT ctx_staff_write()) AND decided_by = (SELECT ctx_user_id())
    AND EXISTS (SELECT 1 FROM loan_request r WHERE r.id = request_id AND ctx_product_ok(r.product_code)));
CREATE POLICY lectura_auditor ON loan_request_decision FOR SELECT TO coopasaportes_lectura USING (true);
