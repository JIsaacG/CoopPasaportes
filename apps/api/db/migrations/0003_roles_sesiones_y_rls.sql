-- 0003 · Roles de base de datos, sesiones verificadas, contexto por transacción y RLS.
--
-- Roles:
--   * Propietario/migraciones: el rol que ejecuta estas migraciones (en Neon, neondb_owner). Solo para migrar e importar.
--   * coopasaportes_app: grupo SIN LOGIN, sin propiedad, sin BYPASSRLS. La aplicación entra con un rol de login creado
--     por SQL (no por la consola de Neon, que da privilegios de neon_superuser) y miembro de este grupo.
--   * coopasaportes_lectura: grupo de solo lectura para auditoría, sin acceso a datos personales cifrados ni a credenciales.
--
-- Contexto: cada transacción de la aplicación empieza con  SELECT coopasaportes.ctx_open($token)  (token de la sesión verificada).
-- El contexto vale solo dentro de esa transacción: si una conexión del pool lo arrastrara, la marca de transacción ya no coincide.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'coopasaportes_app') THEN
    CREATE ROLE coopasaportes_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'coopasaportes_lectura') THEN
    CREATE ROLE coopasaportes_lectura NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END $$;

/* ───────── Contexto de la sesión verificada ───────── */
-- Identifica la transacción en curso (conexión + inicio de la transacción). No asigna txid: funciona en réplicas de lectura.
CREATE FUNCTION ctx_tx_tag() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT pg_backend_pid()::text || '@' || ((extract(epoch FROM now()) * 1000000)::bigint)::text
$$;

CREATE FUNCTION ctx_session() RETURNS TABLE (session_id uuid, user_id uuid, role rol_usuario, member_id uuid, extra_permissions text[], mfa_verified_at timestamptz, reauth_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
  SELECT s.id, u.id, u.role, u.member_id, u.extra_permissions, s.mfa_verified_at, s.reauth_at
  FROM user_session s JOIN app_user u ON u.id = s.user_id
  WHERE nullif(current_setting('coopasaportes.session_tx', true), '') = ctx_tx_tag()
    AND s.token_hash = sha256(convert_to(nullif(current_setting('coopasaportes.session_token', true), ''), 'UTF8'))
    AND s.revoked_at IS NULL AND now() < s.idle_expires_at AND now() < s.absolute_expires_at AND u.active
$$;

CREATE FUNCTION ctx_user_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$ SELECT user_id FROM ctx_session() $$;
CREATE FUNCTION ctx_role() RETURNS rol_usuario LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$ SELECT role FROM ctx_session() $$;
CREATE FUNCTION ctx_member_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$ SELECT member_id FROM ctx_session() $$;

-- MFA: exigido al personal (salvo que la política, que solo cambia el propietario, lo desactive para pruebas).
CREATE FUNCTION ctx_mfa_ok() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
  SELECT coalesce((SELECT s.role = 'SOCIO' OR s.mfa_verified_at IS NOT NULL OR NOT p.mfa_required_for_staff
                   FROM ctx_session() s CROSS JOIN security_policy p), false)
$$;
CREATE FUNCTION ctx_recent_auth() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
  SELECT coalesce((SELECT s.reauth_at >= now() - p.recent_auth_window FROM ctx_session() s CROSS JOIN security_policy p), false)
$$;
CREATE FUNCTION ctx_staff_read() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
  SELECT coalesce(ctx_role() IN ('GERENTE', 'OPERADOR', 'CONSULTA', 'SISTEMA'), false)
$$;
CREATE FUNCTION ctx_staff_write() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
  SELECT coalesce(ctx_role() IN ('GERENTE', 'OPERADOR', 'SISTEMA'), false) AND ctx_mfa_ok()
$$;
CREATE FUNCTION ctx_approver() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
  SELECT coalesce(ctx_role() = 'GERENTE', false) AND ctx_mfa_ok()
$$;
CREATE FUNCTION ctx_pii_read() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
  SELECT coalesce(ctx_role() IN ('GERENTE', 'OPERADOR'), false) AND ctx_mfa_ok()
$$;
CREATE FUNCTION ctx_user_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
  SELECT coalesce((SELECT s.role = 'ADMIN_TECNICO' OR 'users.manage' = ANY (s.extra_permissions) FROM ctx_session() s), false) AND ctx_mfa_ok()
$$;
CREATE FUNCTION ctx_auditor() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
  SELECT coalesce(ctx_role() IN ('GERENTE', 'CONSULTA', 'ADMIN_TECNICO'), false) AND ctx_mfa_ok()
$$;

-- Abre el contexto de la transacción. Devuelve el usuario, o NULL si el token no corresponde a una sesión vigente.
CREATE FUNCTION ctx_open(p_token text) RETURNS TABLE (user_id uuid, role rol_usuario, member_id uuid, mfa_ok boolean, recent_auth boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
BEGIN
  PERFORM set_config('coopasaportes.session_token', coalesce(p_token, ''), true);
  PERFORM set_config('coopasaportes.session_tx', ctx_tx_tag(), true);
  RETURN QUERY SELECT s.user_id, s.role, s.member_id, ctx_mfa_ok(), ctx_recent_auth() FROM ctx_session() s;
END $$;

/* ───────── Sesiones (el token solo lo conoce el navegador; la base guarda su hash) ───────── */
CREATE FUNCTION new_token() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
$$;

CREATE FUNCTION session_create(p_user_id uuid, p_mfa_verified boolean, p_ip text, p_user_agent text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
DECLARE v_token text := new_token(); p security_policy;
BEGIN
  SELECT * INTO p FROM security_policy;
  IF NOT EXISTS (SELECT 1 FROM app_user WHERE id = p_user_id AND active) THEN
    RAISE EXCEPTION 'Usuario inexistente o inactivo' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO user_session (user_id, token_hash, idle_expires_at, absolute_expires_at, mfa_verified_at, ip_hash, user_agent)
  VALUES (p_user_id, sha256(convert_to(v_token, 'UTF8')), now() + least(p.session_idle_timeout, p.session_absolute_timeout),
          now() + p.session_absolute_timeout, CASE WHEN p_mfa_verified THEN now() END,
          CASE WHEN p_ip IS NOT NULL THEN sha256(convert_to(p_ip, 'UTF8')) END, left(p_user_agent, 300));
  RETURN v_token;
END $$;

-- Extiende la inactividad (nunca más allá de la duración máxima). Falso si la sesión ya no vale.
CREATE FUNCTION session_touch(p_token text) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
DECLARE n integer;
BEGIN
  UPDATE user_session s SET last_seen_at = now(), idle_expires_at = least(now() + p.session_idle_timeout, s.absolute_expires_at)
  FROM security_policy p, app_user u
  WHERE s.token_hash = sha256(convert_to(p_token, 'UTF8')) AND u.id = s.user_id AND u.active
    AND s.revoked_at IS NULL AND now() < s.idle_expires_at AND now() < s.absolute_expires_at;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END $$;

-- Autenticación reciente (tras pedir de nuevo la contraseña y, si aplica, el segundo factor).
CREATE FUNCTION session_reauth(p_token text, p_mfa_verified boolean) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
DECLARE n integer;
BEGIN
  UPDATE user_session SET reauth_at = now(), mfa_verified_at = CASE WHEN p_mfa_verified THEN now() ELSE mfa_verified_at END
  WHERE token_hash = sha256(convert_to(p_token, 'UTF8')) AND revoked_at IS NULL AND now() < idle_expires_at AND now() < absolute_expires_at;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END $$;

CREATE FUNCTION session_revoke(p_token text, p_reason text) RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
  UPDATE user_session SET revoked_at = now(), revoke_reason = coalesce(nullif(p_reason, ''), 'Cierre de sesión')
  WHERE token_hash = sha256(convert_to(p_token, 'UTF8')) AND revoked_at IS NULL
$$;

-- Cambiar rol, permisos, contraseña, vínculo o estado de un usuario revoca TODAS sus sesiones.
CREATE FUNCTION tg_revocar_sesiones() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role OR NEW.extra_permissions IS DISTINCT FROM OLD.extra_permissions OR NEW.active IS DISTINCT FROM OLD.active
     OR NEW.password_hash IS DISTINCT FROM OLD.password_hash OR NEW.member_id IS DISTINCT FROM OLD.member_id THEN
    UPDATE user_session SET revoked_at = now(), revoke_reason = 'Cambio de credenciales, permisos o estado del usuario'
    WHERE user_id = NEW.id AND revoked_at IS NULL;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER revocar_sesiones AFTER UPDATE ON app_user FOR EACH ROW EXECUTE FUNCTION tg_revocar_sesiones();

-- Nadie cambia su propio rol ni sus propios permisos.
CREATE FUNCTION tg_sin_autoescalamiento() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
BEGIN
  IF NEW.id = ctx_user_id() AND (NEW.role IS DISTINCT FROM OLD.role OR NEW.extra_permissions IS DISTINCT FROM OLD.extra_permissions OR NEW.active IS DISTINCT FROM OLD.active) THEN
    RAISE EXCEPTION 'Un usuario no puede cambiar su propio rol, permisos ni estado' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sin_autoescalamiento BEFORE UPDATE ON app_user FOR EACH ROW EXECUTE FUNCTION tg_sin_autoescalamiento();

/* ───────── Inicio de sesión y límite de intentos (compartido entre instancias serverless) ───────── */
CREATE FUNCTION auth_user_for_login(p_username text) RETURNS TABLE (id uuid, password_hash text, active boolean, must_change_password boolean, role rol_usuario)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
  SELECT u.id, u.password_hash, u.active, u.must_change_password, u.role FROM app_user u WHERE lower(u.username) = lower(p_username)
$$;

-- Segundos de espera (0 = puede intentar). La clave (usuario|IP) se guarda solo como hash.
CREATE FUNCTION auth_retry_after(p_key text) RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
DECLARE p security_policy; v_first timestamptz; v_count integer;
BEGIN
  SELECT * INTO p FROM security_policy;
  SELECT count(*), min(attempted_at) INTO v_count, v_first FROM login_attempt
  WHERE key_hash = sha256(convert_to(p_key, 'UTF8')) AND NOT success AND attempted_at > now() - p.login_window;
  IF v_count < p.login_max_failures THEN RETURN 0; END IF;
  RETURN greatest(1, ceil(extract(epoch FROM (v_first + p.login_window - now())))::integer);
END $$;

CREATE FUNCTION auth_record_attempt(p_key text, p_success boolean) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
BEGIN
  IF p_success THEN
    DELETE FROM login_attempt WHERE key_hash = sha256(convert_to(p_key, 'UTF8'));
  ELSE
    INSERT INTO login_attempt (key_hash, success) VALUES (sha256(convert_to(p_key, 'UTF8')), false);
  END IF;
  DELETE FROM login_attempt WHERE attempted_at < now() - interval '1 day';
END $$;

/* ───────── Recuperación de contraseña: un solo uso, con vencimiento ───────── */
-- La aplicación responde lo mismo exista o no el usuario; esta función devuelve NULL si no existe o está inactivo.
CREATE FUNCTION password_reset_create(p_username text) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
DECLARE v_user uuid; v_token text := new_token(); p security_policy;
BEGIN
  SELECT * INTO p FROM security_policy;
  SELECT id INTO v_user FROM app_user WHERE lower(username) = lower(p_username) AND active;
  IF v_user IS NULL THEN RETURN NULL; END IF;
  UPDATE password_reset SET used_at = now() WHERE user_id = v_user AND used_at IS NULL;
  INSERT INTO password_reset (user_id, token_hash, expires_at) VALUES (v_user, sha256(convert_to(v_token, 'UTF8')), now() + p.password_reset_ttl);
  RETURN v_token;
END $$;

-- Consume el token y cambia la contraseña en un solo paso. Falso si el token no vale (usado, vencido o inexistente).
CREATE FUNCTION password_reset_complete(p_token text, p_new_hash text) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
DECLARE v_user uuid;
BEGIN
  UPDATE password_reset SET used_at = now()
  WHERE token_hash = sha256(convert_to(p_token, 'UTF8')) AND used_at IS NULL AND now() < expires_at
  RETURNING user_id INTO v_user;
  IF v_user IS NULL THEN RETURN false; END IF;
  UPDATE app_user SET password_hash = p_new_hash, password_changed_at = now(), must_change_password = false WHERE id = v_user AND active;
  RETURN FOUND;
END $$;

-- Cambio de la propia contraseña: exige autenticación reciente.
CREATE FUNCTION user_set_own_password(p_new_hash text) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = coopasaportes, pg_catalog AS $$
BEGIN
  IF ctx_user_id() IS NULL OR NOT ctx_recent_auth() THEN
    RAISE EXCEPTION 'Se requiere autenticación reciente' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app_user SET password_hash = p_new_hash, password_changed_at = now(), must_change_password = false WHERE id = ctx_user_id();
END $$;

/* ───────── Privilegios: denegación por defecto ───────── */
REVOKE ALL ON SCHEMA coopasaportes FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA coopasaportes FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA coopasaportes FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA coopasaportes FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA coopasaportes REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
GRANT USAGE ON SCHEMA coopasaportes TO coopasaportes_app, coopasaportes_lectura;

GRANT EXECUTE ON FUNCTION ctx_open(text), ctx_user_id(), ctx_role(), ctx_member_id(), ctx_mfa_ok(), ctx_recent_auth(), ctx_staff_read(),
  ctx_staff_write(), ctx_approver(), ctx_pii_read(), ctx_user_admin(), ctx_auditor(),
  session_create(uuid, boolean, text, text), session_touch(text), session_reauth(text, boolean), session_revoke(text, text),
  auth_user_for_login(text), auth_retry_after(text), auth_record_attempt(text, boolean),
  password_reset_create(text), password_reset_complete(text, text), user_set_own_password(text), audit_verify(), audit_chain_tail(), audit_canonical(audit_log) TO coopasaportes_app;
GRANT EXECUTE ON FUNCTION audit_verify() TO coopasaportes_lectura;

-- Lectura y escritura por tabla. Ninguna tabla concede DELETE ni TRUNCATE a la aplicación, salvo el plan de un préstamo sin desembolsar.
GRANT SELECT ON security_policy, ledger_account, treasury_balance, reconciliation TO coopasaportes_app;
GRANT SELECT, UPDATE ON settings TO coopasaportes_app;
GRANT SELECT, INSERT, UPDATE ON member, member_pii, member_document, product_version, treasury_account, closing, closing_row,
  contribution_obligation, loan, loan_ledger_line, aux_document, counter TO coopasaportes_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON loan_schedule_row TO coopasaportes_app;
GRANT SELECT, INSERT ON event, journal_entry, journal_line, loan_approval, loan_exception, loan_refinance, receipt, receipt_allocation,
  receipt_proof, receipt_reversal, idempotency_key TO coopasaportes_app;
GRANT SELECT, INSERT ON savings_move, loan_payment TO coopasaportes_app;
GRANT UPDATE (reversal_receipt_id) ON savings_move, loan_payment TO coopasaportes_app;
GRANT SELECT (id, username, display_name, role, extra_permissions, password_changed_at, active, must_change_password, member_id, created_at, updated_at, revision),
  INSERT (id, username, display_name, role, extra_permissions, password_hash, active, must_change_password, member_id),
  UPDATE (display_name, role, extra_permissions, password_hash, password_changed_at, active, must_change_password, member_id) ON app_user TO coopasaportes_app;
GRANT SELECT, INSERT (id, at, actor, actor_user_id, actor_role, action, entity, entity_id, result, reason, correlation_id, detail) ON audit_log TO coopasaportes_app;
GRANT SELECT ON row_history TO coopasaportes_app;

-- Auditor: todo lo financiero y la bitácora; ni datos personales cifrados, ni expedientes, ni credenciales.
GRANT SELECT ON settings, security_policy, member, product_version, treasury_account, treasury_balance, reconciliation, ledger_account, event, journal_entry,
  journal_line, closing, closing_row, contribution_obligation, loan, loan_schedule_row, loan_ledger_line, loan_approval, loan_exception,
  loan_refinance, receipt, receipt_allocation, receipt_reversal, loan_payment, savings_move, audit_log, row_history TO coopasaportes_lectura;

/* ───────── RLS: defensa adicional a la autorización del servidor ───────── */
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['settings', 'security_policy', 'member', 'member_pii', 'member_document', 'app_user', 'user_session', 'user_mfa_factor',
    'login_attempt', 'password_reset', 'product_version', 'treasury_account', 'ledger_account', 'event', 'journal_entry', 'journal_line',
    'closing', 'closing_row', 'contribution_obligation', 'loan', 'loan_schedule_row', 'loan_ledger_line', 'loan_approval', 'loan_exception',
    'loan_refinance', 'receipt', 'receipt_allocation', 'receipt_proof', 'receipt_reversal', 'loan_payment', 'savings_move', 'idempotency_key',
    'counter', 'audit_log', 'row_history', 'aux_document'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
  -- Auditor: lectura completa de lo que tiene concedido (no tiene sesión de aplicación).
  FOREACH t IN ARRAY ARRAY['settings', 'security_policy', 'member', 'product_version', 'treasury_account', 'ledger_account', 'event', 'journal_entry',
    'journal_line', 'closing', 'closing_row', 'contribution_obligation', 'loan', 'loan_schedule_row', 'loan_ledger_line', 'loan_approval',
    'loan_exception', 'loan_refinance', 'receipt', 'receipt_allocation', 'receipt_reversal', 'loan_payment', 'savings_move', 'audit_log', 'row_history'] LOOP
    EXECUTE format('CREATE POLICY lectura_auditor ON %I FOR SELECT TO coopasaportes_lectura USING (true)', t);
  END LOOP;
END $$;

-- Configuración
CREATE POLICY ver ON settings FOR SELECT TO coopasaportes_app USING ((SELECT ctx_user_id()) IS NOT NULL);
CREATE POLICY cambiar ON settings FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_approver())) WITH CHECK ((SELECT ctx_approver()) AND (SELECT ctx_recent_auth()));
CREATE POLICY ver ON security_policy FOR SELECT TO coopasaportes_app USING (true);
CREATE POLICY ver ON product_version FOR SELECT TO coopasaportes_app USING ((SELECT ctx_user_id()) IS NOT NULL);
CREATE POLICY crear ON product_version FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_approver()));
CREATE POLICY cambiar ON product_version FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_approver())) WITH CHECK ((SELECT ctx_approver()));

-- Afiliados: el socio solo ve lo suyo; los datos personales, solo gerencia y caja.
CREATE POLICY ver ON member FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_read()) OR id = (SELECT ctx_member_id()));
CREATE POLICY crear ON member FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY cambiar ON member FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_staff_write())) WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY ver ON member_pii FOR SELECT TO coopasaportes_app USING ((SELECT ctx_pii_read()) OR member_id = (SELECT ctx_member_id()));
CREATE POLICY crear ON member_pii FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY cambiar ON member_pii FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_staff_write())) WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY ver ON member_document FOR SELECT TO coopasaportes_app USING ((SELECT ctx_pii_read()) OR member_id = (SELECT ctx_member_id()));
CREATE POLICY crear ON member_document FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY cambiar ON member_document FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_staff_write())) WITH CHECK ((SELECT ctx_staff_write()));

-- Usuarios: administración técnica separada; cambios con autenticación reciente.
CREATE POLICY ver ON app_user FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_read()) OR (SELECT ctx_user_admin()) OR id = (SELECT ctx_user_id()));
CREATE POLICY crear ON app_user FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_user_admin()) AND (SELECT ctx_recent_auth()));
CREATE POLICY cambiar ON app_user FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_user_admin())) WITH CHECK ((SELECT ctx_user_admin()) AND (SELECT ctx_recent_auth()));

-- Caja, bancos y contabilidad: solo personal; las cuentas las crea gerencia.
CREATE POLICY ver ON treasury_account FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_read()));
CREATE POLICY crear ON treasury_account FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_approver()));
CREATE POLICY cambiar ON treasury_account FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_approver())) WITH CHECK ((SELECT ctx_approver()));
CREATE POLICY ver ON ledger_account FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_read()));
CREATE POLICY ver ON journal_entry FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_read()));
CREATE POLICY crear ON journal_entry FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY ver ON journal_line FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_read()));
CREATE POLICY crear ON journal_line FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY ver ON event FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_read()) OR (SELECT ctx_auditor()));
CREATE POLICY crear ON event FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_user_id()) IS NOT NULL);

-- Cierres y aportaciones
CREATE POLICY ver ON closing FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_read()));
CREATE POLICY crear ON closing FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_approver()));
CREATE POLICY cambiar ON closing FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_approver())) WITH CHECK ((SELECT ctx_approver()));
CREATE POLICY ver ON closing_row FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_read()) OR member_id = (SELECT ctx_member_id()));
CREATE POLICY crear ON closing_row FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_approver()));
CREATE POLICY cambiar ON closing_row FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_approver())) WITH CHECK ((SELECT ctx_approver()));
CREATE POLICY ver ON contribution_obligation FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_read()) OR member_id = (SELECT ctx_member_id()));
CREATE POLICY crear ON contribution_obligation FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY cambiar ON contribution_obligation FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_staff_write())) WITH CHECK ((SELECT ctx_staff_write()));

-- Préstamos: el socio ve los suyos; las tablas hijas heredan la visibilidad del préstamo.
CREATE POLICY ver ON loan FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_read()) OR member_id = (SELECT ctx_member_id()));
CREATE POLICY crear ON loan FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY cambiar ON loan FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_staff_write())) WITH CHECK ((SELECT ctx_staff_write()));
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['loan_schedule_row', 'loan_ledger_line', 'loan_exception', 'loan_refinance', 'loan_payment', 'loan_approval'] LOOP
    EXECUTE format('CREATE POLICY ver ON %I FOR SELECT TO coopasaportes_app USING (EXISTS (SELECT 1 FROM loan l WHERE l.id = loan_id))', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['loan_schedule_row', 'loan_ledger_line', 'loan_exception', 'loan_refinance', 'loan_payment'] LOOP
    EXECUTE format('CREATE POLICY crear ON %I FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_staff_write()))', t);
  END LOOP;
END $$;
CREATE POLICY cambiar ON loan_schedule_row FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_staff_write())) WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY borrar ON loan_schedule_row FOR DELETE TO coopasaportes_app USING ((SELECT ctx_staff_write()));
CREATE POLICY cambiar ON loan_ledger_line FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_staff_write())) WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY anular ON loan_payment FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_approver())) WITH CHECK ((SELECT ctx_approver()));
CREATE POLICY crear ON loan_approval FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_approver()) AND approver = (SELECT ctx_user_id())::text);

-- Recibos: el socio ve los suyos; anular es de gerencia, con autenticación reciente.
CREATE POLICY ver ON receipt FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_read()) OR member_id = (SELECT ctx_member_id()));
CREATE POLICY crear ON receipt FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY ver ON receipt_allocation FOR SELECT TO coopasaportes_app USING (EXISTS (SELECT 1 FROM receipt r WHERE r.id = receipt_id));
CREATE POLICY crear ON receipt_allocation FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY ver ON receipt_proof FOR SELECT TO coopasaportes_app USING (EXISTS (SELECT 1 FROM receipt r WHERE r.id = receipt_id));
CREATE POLICY crear ON receipt_proof FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY ver ON receipt_reversal FOR SELECT TO coopasaportes_app USING (EXISTS (SELECT 1 FROM receipt r WHERE r.id = receipt_id));
CREATE POLICY crear ON receipt_reversal FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_approver()) AND (SELECT ctx_recent_auth()));

-- Ahorro
CREATE POLICY ver ON savings_move FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_read()) OR member_id = (SELECT ctx_member_id()));
CREATE POLICY crear ON savings_move FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY anular ON savings_move FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_approver())) WITH CHECK ((SELECT ctx_approver()));

-- Idempotencia, correlativos, auditoría, historial y auxiliares
CREATE POLICY propia ON idempotency_key FOR SELECT TO coopasaportes_app USING (user_id = (SELECT ctx_user_id()));
CREATE POLICY crear ON idempotency_key FOR INSERT TO coopasaportes_app WITH CHECK (user_id = (SELECT ctx_user_id()));
CREATE POLICY ver ON counter FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_write()));
CREATE POLICY crear ON counter FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY cambiar ON counter FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_staff_write())) WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY ver ON audit_log FOR SELECT TO coopasaportes_app USING ((SELECT ctx_auditor()));
-- Se registra incluso sin sesión (intentos fallidos); el actor y la hora los fija el trigger.
CREATE POLICY crear ON audit_log FOR INSERT TO coopasaportes_app WITH CHECK (true);
CREATE POLICY ver ON row_history FOR SELECT TO coopasaportes_app USING ((SELECT ctx_auditor()));
CREATE POLICY ver ON aux_document FOR SELECT TO coopasaportes_app USING ((SELECT ctx_staff_read()));
CREATE POLICY crear ON aux_document FOR INSERT TO coopasaportes_app WITH CHECK ((SELECT ctx_staff_write()));
CREATE POLICY cambiar ON aux_document FOR UPDATE TO coopasaportes_app USING ((SELECT ctx_staff_write())) WITH CHECK ((SELECT ctx_staff_write()));
-- user_session, user_mfa_factor, login_attempt y password_reset: sin política ni privilegios para la aplicación (solo funciones).
