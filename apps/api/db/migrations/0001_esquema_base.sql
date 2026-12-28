-- 0001 · Esquema base de COOMUDH: tipos, tablas, llaves, restricciones e índices.
-- Reglas: docs/seguridad/BASE_DE_DATOS.md. Una migración aplicada NUNCA se edita: los cambios van en una nueva.
-- El ejecutor (src/db/migrate.ts) abre la transacción y fija search_path = coomudh, pg_catalog.

CREATE SCHEMA coomudh;
COMMENT ON SCHEMA coomudh IS 'Datos de la cooperativa COOMUDH. Propietario: rol de migraciones. La aplicación usa coomudh_app (sin propiedad ni BYPASSRLS).';

/* ───────── Dominios: dinero con precisión definida (nunca coma flotante) ───────── */
-- Se rechaza (no se redondea en silencio) un importe con más de 2 decimales.
CREATE DOMAIN dinero AS numeric
  CONSTRAINT dinero_rango_y_escala CHECK (VALUE BETWEEN -999999999999.99 AND 999999999999.99 AND scale(VALUE) <= 2);
CREATE DOMAIN dinero_no_neg AS dinero CONSTRAINT dinero_no_negativo CHECK (VALUE >= 0);
CREATE DOMAIN monto AS dinero CONSTRAINT monto_positivo CHECK (VALUE > 0);
-- Tasas como fracción ("0.0125" = 1.25 %).
CREATE DOMAIN tasa AS numeric CONSTRAINT tasa_rango CHECK (VALUE >= 0 AND VALUE <= 10 AND scale(VALUE) <= 10);
CREATE DOMAIN codigo_moneda AS char(3) CONSTRAINT moneda_hnl CHECK (VALUE = 'HNL');
CREATE DOMAIN periodo AS text CONSTRAINT periodo_formato CHECK (VALUE ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
CREATE DOMAIN hash_sha256 AS bytea CONSTRAINT hash_32_bytes CHECK (octet_length(VALUE) = 32);
-- Dato personal cifrado en la aplicación con AES-256-GCM. Formato: versión (0x01) + nonce (12) + texto cifrado (>= 1) + etiqueta (16).
-- La base no puede probar que algo está cifrado; esto impide guardar texto en claro por descuido.
CREATE DOMAIN cifrado AS bytea CONSTRAINT cifrado_formato CHECK (octet_length(VALUE) >= 30 AND get_byte(VALUE, 0) = 1);

/* ───────── Catálogos ───────── */
CREATE TYPE rol_usuario AS ENUM ('GERENTE', 'OPERADOR', 'CONSULTA', 'ADMIN_TECNICO', 'SOCIO', 'SISTEMA');
CREATE TYPE tipo_afiliado AS ENUM ('SOCIO', 'CLIENTE');
CREATE TYPE estado_afiliado AS ENUM ('BORRADOR', 'ACTIVO', 'SUSPENDIDO', 'RETIRO_EN_TRAMITE', 'RETIRADO', 'FALLECIDO');
CREATE TYPE tipo_documento AS ENUM ('DNI', 'PASAPORTE', 'CARNET_RESIDENTE', 'OTRO');
CREATE TYPE tipo_expediente AS ENUM ('PHOTO', 'DNI_FRONT', 'DNI_BACK', 'RTN');
CREATE TYPE tipo_mov_ahorro AS ENUM ('APORTE', 'RETIRO', 'DIVIDENDO', 'NAVIDENO', 'RETIRO_NAVIDENO');
CREATE TYPE origen_dato AS ENUM ('IMPORTADO', 'SISTEMA');
CREATE TYPE codigo_producto AS ENUM ('NORMAL', 'RAPIDO', 'NAVIDENO', 'MORA');
CREATE TYPE estado_producto AS ENUM ('DRAFT', 'APPROVED', 'ACTIVE', 'RETIRED');
CREATE TYPE frecuencia_pago AS ENUM ('MONTHLY', 'BIWEEKLY', 'SINGLE');
CREATE TYPE metodo_amortizacion AS ENUM ('LEVEL_PAYMENT', 'CONSTANT_CAPITAL', 'BULLET');
CREATE TYPE base_interes AS ENUM ('PERIODIC_PRORATA', 'ACT_365_FIXED', 'MENSUAL_SALDO');
CREATE TYPE estado_prestamo AS ENUM ('SOLICITADO', 'EN_REVISION', 'APROBADO', 'RECHAZADO', 'DESISTIDO', 'APROBACION_VENCIDA', 'DESEMBOLSADO', 'CANCELADO_POR_PAGO');
CREATE TYPE tipo_cuenta_caja AS ENUM ('CAJA', 'BANCO');
CREATE TYPE tipo_cuenta_contable AS ENUM ('ACTIVO', 'PASIVO', 'PATRIMONIO', 'INGRESO', 'GASTO');
CREATE TYPE metodo_pago AS ENUM ('EFECTIVO', 'DEPOSITO', 'TRANSFERENCIA', 'OTRO');
CREATE TYPE componente_pago AS ENUM ('CONTRIBUTION', 'NAVIDENO', 'FEES', 'LATE', 'INTEREST', 'CAPITAL');
CREATE TYPE estado_obligacion AS ENUM ('PENDIENTE', 'PARCIAL', 'PAGADA');
CREATE TYPE estado_cierre AS ENUM ('BORRADOR', 'CONFIRMADO');
CREATE TYPE resultado_auditoria AS ENUM ('OK', 'DENEGADO', 'ERROR');
CREATE TYPE tipo_factor_mfa AS ENUM ('TOTP', 'WEBAUTHN');

/* ───────── Política de seguridad (solo la cambia el rol de migraciones) ───────── */
CREATE TABLE security_policy (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  mfa_required_for_staff boolean NOT NULL DEFAULT true,
  session_idle_timeout interval NOT NULL DEFAULT '30 minutes' CHECK (session_idle_timeout BETWEEN '5 minutes' AND '2 hours'),
  session_absolute_timeout interval NOT NULL DEFAULT '8 hours' CHECK (session_absolute_timeout BETWEEN '1 hour' AND '24 hours'),
  recent_auth_window interval NOT NULL DEFAULT '10 minutes' CHECK (recent_auth_window BETWEEN '1 minute' AND '1 hour'),
  login_max_failures integer NOT NULL DEFAULT 5 CHECK (login_max_failures BETWEEN 3 AND 20),
  login_window interval NOT NULL DEFAULT '15 minutes' CHECK (login_window BETWEEN '1 minute' AND '1 day'),
  password_reset_ttl interval NOT NULL DEFAULT '30 minutes' CHECK (password_reset_ttl BETWEEN '5 minutes' AND '1 hour')
);
INSERT INTO security_policy DEFAULT VALUES;
COMMENT ON TABLE security_policy IS 'Valores propuestos, no validados por auditoría. La aplicación solo los lee.';

/* ───────── Ajustes de la cooperativa ───────── */
CREATE TABLE settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  name text NOT NULL CHECK (btrim(name) <> ''),
  legal_id text,
  currency codigo_moneda NOT NULL DEFAULT 'HNL',
  timezone text NOT NULL DEFAULT 'America/Tegucigalpa',
  max_active_members integer CHECK (max_active_members > 0),
  contribution_amount dinero_no_neg,
  contribution_day smallint NOT NULL CHECK (contribution_day BETWEEN 1 AND 31),
  test_environment boolean NOT NULL,
  require_dual_approval_above dinero_no_neg,
  coop_rules jsonb CHECK (coop_rules IS NULL OR jsonb_typeof(coop_rules) = 'object'),
  banner text,
  demo_as_of date,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Hallazgo de la revisión: la fecha de negocio fija solo es válida en un entorno de pruebas.
  CONSTRAINT fecha_fija_solo_en_pruebas CHECK (demo_as_of IS NULL OR test_environment)
);

/* ───────── Afiliados (datos de alto impacto separados y cifrados) ───────── */
CREATE TABLE member (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z]{1,4}-[0-9]{4,6}$'),
  kind tipo_afiliado NOT NULL DEFAULT 'SOCIO',
  status estado_afiliado NOT NULL DEFAULT 'BORRADOR',
  status_reason text NOT NULL DEFAULT '',
  first_names text NOT NULL CHECK (btrim(first_names) <> '' AND length(first_names) <= 120),
  last_names text NOT NULL CHECK (btrim(last_names) <> '' AND length(last_names) <= 120),
  doc_type tipo_documento NOT NULL,
  -- Índice ciego (HMAC del documento normalizado) para detectar duplicados sin guardar el número en claro.
  doc_key text NOT NULL UNIQUE CHECK (length(doc_key) BETWEEN 3 AND 128),
  -- Solo los últimos dígitos, para mostrar el documento enmascarado.
  doc_last4 text CHECK (doc_last4 ~ '^[0-9A-Z]{1,4}$'),
  nationality text NOT NULL DEFAULT 'Hondureña',
  occupation text NOT NULL DEFAULT '',
  department text NOT NULL DEFAULT '',
  municipality text NOT NULL DEFAULT '',
  join_date date,
  resolution_ref text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 4000),
  synthetic boolean NOT NULL DEFAULT false,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  CONSTRAINT activo_con_fecha_ingreso CHECK (status <> 'ACTIVO' OR join_date IS NOT NULL)
);
CREATE INDEX member_nombres_idx ON member (last_names, first_names);

CREATE TABLE member_pii (
  member_id uuid PRIMARY KEY REFERENCES member (id),
  doc_number_enc cifrado,
  rtn_enc cifrado,
  birth_date_enc cifrado,
  address_enc cifrado,
  phone_enc cifrado,
  phone_alt_enc cifrado,
  email_enc cifrado,
  workplace_enc cifrado,
  declared_income_enc cifrado,
  reference_name_enc cifrado,
  reference_phone_enc cifrado,
  reference_relation_enc cifrado,
  -- Versión de la clave de cifrado (rotación). Las claves viven fuera de la base y del repositorio.
  key_version smallint NOT NULL CHECK (key_version > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE member_pii IS 'Solo texto cifrado (AES-256-GCM en la aplicación). El dominio cifrado impide guardar texto en claro.';

-- Los archivos viven en almacenamiento privado (R2); aquí solo su referencia, tipo, tamaño y huella.
CREATE TABLE member_document (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL REFERENCES member (id),
  kind tipo_expediente NOT NULL,
  object_key text NOT NULL UNIQUE CHECK (object_key ~ '^[a-z0-9][a-z0-9/_.-]{9,299}$'),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  sha256 hash_sha256 NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  uploaded_by text NOT NULL,
  deleted_at timestamptz,
  deleted_by text,
  deletion_reason text,
  CONSTRAINT baja_completa CHECK ((deleted_at IS NULL) = (deleted_by IS NULL) AND (deleted_at IS NULL) = (deletion_reason IS NULL))
);
CREATE UNIQUE INDEX member_document_vigente_uq ON member_document (member_id, kind) WHERE deleted_at IS NULL;

/* ───────── Usuarios, sesiones y autenticación ───────── */
CREATE TABLE app_user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL CHECK (username ~ '^[A-Za-z0-9._@+-]{3,120}$'),
  display_name text NOT NULL CHECK (btrim(display_name) <> ''),
  role rol_usuario NOT NULL,
  extra_permissions text[] NOT NULL DEFAULT '{}' CHECK (extra_permissions <@ ARRAY[
    'members.read', 'members.write', 'members.activate', 'contributions.write', 'receipts.write',
    'loans.read', 'loans.request', 'loans.approve', 'loans.disburse', 'products.read', 'products.write', 'products.approve',
    'settings.write', 'treasury.read', 'treasury.write', 'reports.read', 'audit.read', 'users.manage', 'backup.read',
    'reverse.write', 'self.read']::text[]),
  -- Argon2id para contraseñas nuevas; scrypt solo como formato heredado que se reemplaza al iniciar sesión.
  password_hash text NOT NULL CHECK (password_hash ~ '^\$argon2id\$v=19\$m=[0-9]+,t=[0-9]+,p=[0-9]+\$' OR password_hash ~ '^scrypt\$[0-9]+\$'),
  password_changed_at timestamptz,
  active boolean NOT NULL DEFAULT true,
  must_change_password boolean NOT NULL DEFAULT false,
  member_id uuid UNIQUE REFERENCES member (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  CONSTRAINT socio_vinculado CHECK ((role = 'SOCIO') = (member_id IS NOT NULL)),
  -- Separación de funciones: quien aprueba o mueve dinero no administra usuarios.
  CONSTRAINT admin_tecnico_separado CHECK (NOT (role IN ('GERENTE', 'OPERADOR', 'SISTEMA') AND 'users.manage' = ANY (extra_permissions)))
);
CREATE UNIQUE INDEX app_user_username_uq ON app_user (lower(username));

CREATE TABLE user_session (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_user (id),
  token_hash hash_sha256 NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  idle_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  reauth_at timestamptz NOT NULL DEFAULT now(),
  mfa_verified_at timestamptz,
  revoked_at timestamptz,
  revoke_reason text,
  ip_hash hash_sha256,
  user_agent text CHECK (length(user_agent) <= 300),
  CONSTRAINT vencimiento_coherente CHECK (idle_expires_at <= absolute_expires_at),
  CONSTRAINT revocacion_con_motivo CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL))
);
CREATE INDEX user_session_user_idx ON user_session (user_id) WHERE revoked_at IS NULL;

CREATE TABLE user_mfa_factor (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_user (id),
  kind tipo_factor_mfa NOT NULL,
  secret_enc cifrado,
  credential_id bytea UNIQUE,
  public_key bytea,
  label text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT factor_completo CHECK ((kind = 'TOTP' AND secret_enc IS NOT NULL) OR (kind = 'WEBAUTHN' AND credential_id IS NOT NULL AND public_key IS NOT NULL))
);

-- Intentos de acceso en almacenamiento compartido (compatible con serverless). La clave es un hash de usuario+IP.
CREATE TABLE login_attempt (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  key_hash hash_sha256 NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  success boolean NOT NULL
);
CREATE INDEX login_attempt_key_idx ON login_attempt (key_hash, attempted_at);

CREATE TABLE password_reset (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_user (id),
  token_hash hash_sha256 NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  CONSTRAINT vence_pronto CHECK (expires_at > created_at AND expires_at <= created_at + interval '1 hour')
);

/* ───────── Productos de crédito (versionados; una versión aprobada no cambia) ───────── */
CREATE TABLE product_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_code codigo_producto NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  name text NOT NULL CHECK (btrim(name) <> ''),
  description text NOT NULL DEFAULT '',
  status estado_producto NOT NULL DEFAULT 'DRAFT',
  effective_from date,
  currency codigo_moneda NOT NULL DEFAULT 'HNL',
  annual_nominal_rate tasa,
  minimum_principal monto,
  maximum_principal monto,
  minimum_installments integer CHECK (minimum_installments > 0),
  maximum_installments integer CHECK (maximum_installments > 0),
  repayment_frequency frecuencia_pago NOT NULL,
  amortization_method metodo_amortizacion NOT NULL,
  interest_basis base_interes NOT NULL,
  late_interest jsonb NOT NULL CHECK (jsonb_typeof(late_interest) = 'object'),
  fees jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(fees) = 'array'),
  max_active_loans_per_member integer CHECK (max_active_loans_per_member > 0),
  guarantee_pct_of_contributions numeric CHECK (guarantee_pct_of_contributions BETWEEN 0 AND 1),
  required_documents text[] NOT NULL DEFAULT '{}',
  campaign jsonb CHECK (campaign IS NULL OR jsonb_typeof(campaign) = 'object'),
  approval_reference text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_by text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  UNIQUE (product_code, version),
  CONSTRAINT montos_ordenados CHECK (maximum_principal IS NULL OR minimum_principal IS NULL OR maximum_principal >= minimum_principal),
  CONSTRAINT cuotas_ordenadas CHECK (maximum_installments IS NULL OR minimum_installments IS NULL OR maximum_installments >= minimum_installments),
  CONSTRAINT aprobado_con_tasa CHECK (status NOT IN ('APPROVED', 'ACTIVE') OR annual_nominal_rate IS NOT NULL),
  CONSTRAINT aprobado_con_aprobador CHECK (status = 'DRAFT' OR approved_by IS NOT NULL),
  CONSTRAINT activo_con_vigencia CHECK (status <> 'ACTIVE' OR effective_from IS NOT NULL)
);
CREATE UNIQUE INDEX product_version_un_activo_uq ON product_version (product_code) WHERE status = 'ACTIVE';

/* ───────── Caja, bancos y plan de cuentas ───────── */
CREATE TABLE treasury_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9_-]{2,16}$'),
  name text NOT NULL CHECK (btrim(name) <> ''),
  kind tipo_cuenta_caja NOT NULL,
  active boolean NOT NULL DEFAULT true,
  -- Informativo: el saldo real sale SOLO de los asientos (vista treasury_balance). No hay columna de saldo editable.
  opening_balance dinero_no_neg NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ledger_account (
  code text PRIMARY KEY CHECK (code ~ '^[A-Z0-9_:-]{3,40}$'),
  name text NOT NULL,
  kind tipo_cuenta_contable NOT NULL,
  treasury_account_id uuid UNIQUE REFERENCES treasury_account (id),
  CONSTRAINT tesoreria_vinculada CHECK ((treasury_account_id IS NOT NULL) = (code LIKE 'TESORERIA:%'))
);
-- La clasificación de APORTACIONES (pasivo o patrimonio) debe validarla el contador de la cooperativa.
INSERT INTO ledger_account (code, name, kind) VALUES
  ('CARTERA_CREDITOS', 'Cartera de créditos', 'ACTIVO'),
  ('INTERESES_POR_COBRAR', 'Intereses por cobrar', 'ACTIVO'),
  ('MORA_POR_COBRAR', 'Mora por cobrar', 'ACTIVO'),
  ('APORTACIONES_AFILIADOS', 'Aportaciones de afiliados', 'PASIVO'),
  ('AHORRO_NAVIDENO', 'Ahorro navideño', 'PASIVO'),
  ('UTILIDADES_DEL_PERIODO', 'Utilidades del período', 'PATRIMONIO'),
  ('FONDOS_APERTURA', 'Fondos de apertura', 'PATRIMONIO'),
  ('INGRESO_INTERESES', 'Ingreso por intereses', 'INGRESO'),
  ('INGRESO_MORA', 'Ingreso por mora', 'INGRESO'),
  ('INGRESO_GASTOS_ADMINISTRATIVOS', 'Ingreso por gastos administrativos', 'INGRESO');

/* ───────── Eventos y contabilidad (solo inserción) ───────── */
CREATE TABLE event (
  id uuid PRIMARY KEY,
  type text NOT NULL CHECK (type ~ '^[a-z_]+(\.[a-z_]+)+$'),
  actor text NOT NULL,
  actor_user_id uuid REFERENCES app_user (id),
  at timestamptz NOT NULL DEFAULT now(),
  business_date date NOT NULL,
  prev_rev text,
  payload_hash text CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  idempotency_key text,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX event_at_idx ON event (at);

CREATE TABLE journal_entry (
  id uuid PRIMARY KEY,
  entry_date date NOT NULL,
  event_id uuid NOT NULL REFERENCES event (id),
  description text NOT NULL CHECK (btrim(description) <> ''),
  -- Corrección de un movimiento confirmado: asiento espejo vinculado y con motivo.
  reverses_entry_id uuid UNIQUE REFERENCES journal_entry (id),
  reversal_reason text,
  -- Fecha real de registro, distinta de la fecha contable: deja visible cualquier registro con fecha atrasada.
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reverso_no_propio CHECK (reverses_entry_id <> id),
  CONSTRAINT reverso_con_motivo CHECK ((reverses_entry_id IS NULL) = (reversal_reason IS NULL))
);
CREATE INDEX journal_entry_fecha_idx ON journal_entry (entry_date);
CREATE INDEX journal_entry_evento_idx ON journal_entry (event_id);

CREATE TABLE journal_line (
  entry_id uuid NOT NULL REFERENCES journal_entry (id),
  line_no smallint NOT NULL CHECK (line_no > 0),
  account text NOT NULL REFERENCES ledger_account (code),
  debit dinero_no_neg NOT NULL DEFAULT 0,
  credit dinero_no_neg NOT NULL DEFAULT 0,
  memo text,
  PRIMARY KEY (entry_id, line_no),
  CONSTRAINT debe_o_haber CHECK ((debit > 0) <> (credit > 0))
);
CREATE INDEX journal_line_cuenta_idx ON journal_line (account);

/* ───────── Cierres de período y dividendos ───────── */
CREATE TABLE closing (
  id uuid PRIMARY KEY,
  label text NOT NULL CHECK (btrim(label) <> ''),
  period_start date NOT NULL,
  period_end date NOT NULL,
  monthly_rate tasa NOT NULL,
  status estado_cierre NOT NULL,
  income jsonb NOT NULL CHECK (jsonb_typeof(income) = 'object'),
  expenses jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(expenses) = 'array'),
  utility dinero NOT NULL,
  theoretical_total dinero NOT NULL,
  factor numeric NOT NULL CHECK (factor >= 0),
  distributed dinero NOT NULL,
  surplus dinero NOT NULL,
  source origen_dato NOT NULL,
  confirmed_at timestamptz,
  confirmed_by text,
  official jsonb CHECK (official IS NULL OR jsonb_typeof(official) = 'object'),
  created_txid bigint NOT NULL DEFAULT txid_current(),
  CONSTRAINT periodo_ordenado CHECK (period_end > period_start),
  CONSTRAINT confirmado_completo CHECK ((status = 'CONFIRMADO') = (confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL))
);

CREATE TABLE closing_row (
  closing_id uuid NOT NULL REFERENCES closing (id),
  member_id uuid NOT NULL REFERENCES member (id),
  opening dinero NOT NULL,
  deposits dinero_no_neg NOT NULL,
  withdrawals dinero_no_neg NOT NULL,
  theoretical dinero NOT NULL,
  adjusted dinero NOT NULL,
  official dinero,
  detail jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(detail) = 'array'),
  PRIMARY KEY (closing_id, member_id)
);
CREATE INDEX closing_row_member_idx ON closing_row (member_id);

/* ───────── Aportaciones esperadas ───────── */
CREATE TABLE contribution_obligation (
  id text PRIMARY KEY CHECK (length(id) BETWEEN 3 AND 80),
  member_id uuid NOT NULL REFERENCES member (id),
  period periodo NOT NULL,
  due_date date NOT NULL,
  expected dinero_no_neg NOT NULL,
  paid dinero_no_neg NOT NULL DEFAULT 0,
  status estado_obligacion NOT NULL,
  UNIQUE (member_id, period),
  CONSTRAINT estado_coherente CHECK (
    (status = 'PENDIENTE' AND paid = 0) OR (status = 'PARCIAL' AND paid > 0 AND paid < expected) OR (status = 'PAGADA' AND paid >= expected))
);
CREATE INDEX contribution_obligation_periodo_idx ON contribution_obligation (period);

/* ───────── Préstamos ───────── */
CREATE TABLE loan (
  id uuid PRIMARY KEY,
  number text NOT NULL UNIQUE CHECK (number ~ '^[A-Z]{1,3}-[0-9]{4}-[0-9]{3,6}$'),
  member_id uuid NOT NULL REFERENCES member (id),
  guarantor_member_id uuid REFERENCES member (id),
  product_version_id uuid NOT NULL REFERENCES product_version (id),
  product_code codigo_producto NOT NULL,
  status estado_prestamo NOT NULL,
  principal monto NOT NULL,
  installments integer NOT NULL CHECK (installments BETWEEN 1 AND 600),
  purpose text NOT NULL CHECK (btrim(purpose) <> ''),
  requested_at timestamptz NOT NULL,
  requested_by text,
  approved_by text,
  approved_at timestamptz,
  decision_reason text,
  disbursed_at timestamptz,
  disbursement_date date,
  disbursement_account_id uuid REFERENCES treasury_account (id),
  -- Condiciones congeladas al aprobar (tasa, método, gastos y simulación). No cambian después.
  contract jsonb CHECK (contract IS NULL OR jsonb_typeof(contract) = 'object'),
  paid_capital dinero_no_neg NOT NULL DEFAULT 0,
  paid_interest dinero_no_neg NOT NULL DEFAULT 0,
  paid_fees dinero_no_neg NOT NULL DEFAULT 0,
  paid_late dinero_no_neg NOT NULL DEFAULT 0,
  guarantee_reserved dinero_no_neg NOT NULL DEFAULT 0,
  accrual jsonb CHECK (accrual IS NULL OR jsonb_typeof(accrual) = 'object'),
  request jsonb CHECK (request IS NULL OR jsonb_typeof(request) = 'object'),
  origin origen_dato NOT NULL,
  closed_at timestamptz,
  closed_reason text,
  refinanced_by uuid REFERENCES loan (id),
  import_meta jsonb CHECK (import_meta IS NULL OR jsonb_typeof(import_meta) = 'object'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_txid bigint NOT NULL DEFAULT txid_current(),
  CONSTRAINT aval_distinto CHECK (guarantor_member_id IS NULL OR guarantor_member_id <> member_id),
  CONSTRAINT refinanciado_por_otro CHECK (refinanced_by IS NULL OR refinanced_by <> id),
  CONSTRAINT desembolso_con_fecha CHECK (status NOT IN ('DESEMBOLSADO', 'CANCELADO_POR_PAGO') OR (disbursed_at IS NOT NULL AND disbursement_date IS NOT NULL)),
  CONSTRAINT desembolso_con_cuenta CHECK (origin = 'IMPORTADO' OR status NOT IN ('DESEMBOLSADO', 'CANCELADO_POR_PAGO') OR disbursement_account_id IS NOT NULL),
  CONSTRAINT aprobado_con_contrato CHECK (origin = 'IMPORTADO' OR status IN ('SOLICITADO', 'EN_REVISION', 'RECHAZADO', 'DESISTIDO') OR contract IS NOT NULL),
  CONSTRAINT aprobado_con_aprobador CHECK (origin = 'IMPORTADO' OR status IN ('SOLICITADO', 'EN_REVISION', 'RECHAZADO', 'DESISTIDO') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  -- Separación de funciones: nadie aprueba un crédito que él mismo solicitó.
  CONSTRAINT no_autoaprobacion CHECK (origin = 'IMPORTADO' OR approved_by IS NULL OR requested_by IS NULL OR approved_by <> requested_by),
  CONSTRAINT cancelado_con_fecha CHECK (status <> 'CANCELADO_POR_PAGO' OR closed_at IS NOT NULL)
);
CREATE INDEX loan_member_idx ON loan (member_id);
CREATE INDEX loan_estado_idx ON loan (status);

CREATE TABLE loan_schedule_row (
  loan_id uuid NOT NULL REFERENCES loan (id),
  n integer NOT NULL CHECK (n > 0),
  due_date date NOT NULL,
  opening_balance dinero NOT NULL,
  capital dinero NOT NULL,
  interest dinero_no_neg NOT NULL,
  fees dinero_no_neg NOT NULL,
  payment dinero_no_neg NOT NULL,
  closing_balance dinero NOT NULL,
  PRIMARY KEY (loan_id, n)
);

-- Tabla real del préstamo (método COOMUDH): período por período. Cada cambio queda en row_history.
CREATE TABLE loan_ledger_line (
  loan_id uuid NOT NULL REFERENCES loan (id),
  n integer NOT NULL CHECK (n > 0),
  due_date date NOT NULL,
  opening dinero NOT NULL,
  interest dinero_no_neg NOT NULL,
  paid dinero_no_neg NOT NULL,
  capital dinero NOT NULL,
  closing dinero NOT NULL,
  note text NOT NULL DEFAULT '',
  source origen_dato NOT NULL,
  PRIMARY KEY (loan_id, n)
);

CREATE TABLE loan_approval (
  loan_id uuid NOT NULL REFERENCES loan (id),
  approver text NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (loan_id, approver)
);

CREATE TABLE loan_exception (
  loan_id uuid NOT NULL REFERENCES loan (id),
  seq smallint NOT NULL CHECK (seq > 0),
  rule text NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) >= 3),
  approver text NOT NULL,
  PRIMARY KEY (loan_id, seq)
);

CREATE TABLE loan_refinance (
  loan_id uuid NOT NULL REFERENCES loan (id),
  refinanced_loan_id uuid NOT NULL UNIQUE REFERENCES loan (id),
  number text NOT NULL,
  amount dinero_no_neg NOT NULL,
  PRIMARY KEY (loan_id, refinanced_loan_id),
  CONSTRAINT refinancia_otro CHECK (loan_id <> refinanced_loan_id)
);

/* ───────── Recibos de cobro ───────── */
CREATE TABLE receipt (
  id uuid PRIMARY KEY,
  folio text NOT NULL UNIQUE CHECK (folio ~ '^REC-[0-9]{4}-[0-9]{6}$'),
  member_id uuid NOT NULL REFERENCES member (id),
  business_date date NOT NULL,
  account_id uuid NOT NULL REFERENCES treasury_account (id),
  method metodo_pago NOT NULL,
  external_ref text NOT NULL DEFAULT '' CHECK (length(external_ref) <= 120),
  total monto NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  command_id uuid NOT NULL,
  journal_entry_id uuid UNIQUE REFERENCES journal_entry (id),
  revision_ref text,
  -- Solo pasa de false a true, y únicamente al registrar su reverso (receipt_reversal).
  reversed boolean NOT NULL DEFAULT false
);
CREATE INDEX receipt_member_idx ON receipt (member_id);
CREATE INDEX receipt_fecha_idx ON receipt (business_date);
-- Pago duplicado: la misma referencia bancaria no se registra dos veces en la misma cuenta (salvo que el primero se anule).
CREATE UNIQUE INDEX receipt_referencia_uq ON receipt (account_id, lower(btrim(external_ref))) WHERE btrim(external_ref) <> '' AND NOT reversed;

CREATE TABLE receipt_allocation (
  receipt_id uuid NOT NULL REFERENCES receipt (id),
  line_no smallint NOT NULL CHECK (line_no > 0),
  component componente_pago NOT NULL,
  amount monto NOT NULL,
  loan_id uuid REFERENCES loan (id),
  obligation_id text REFERENCES contribution_obligation (id),
  period integer CHECK (period > 0),
  PRIMARY KEY (receipt_id, line_no),
  CONSTRAINT linea_de_prestamo CHECK (component NOT IN ('CAPITAL', 'INTEREST', 'LATE', 'FEES') OR loan_id IS NOT NULL),
  CONSTRAINT linea_de_ahorro CHECK (component NOT IN ('CONTRIBUTION', 'NAVIDENO') OR loan_id IS NULL)
);
CREATE INDEX receipt_allocation_loan_idx ON receipt_allocation (loan_id);

CREATE TABLE receipt_proof (
  receipt_id uuid PRIMARY KEY REFERENCES receipt (id),
  object_key text NOT NULL UNIQUE CHECK (object_key ~ '^[a-z0-9][a-z0-9/_.-]{9,299}$'),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  sha256 hash_sha256 NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  uploaded_by text NOT NULL
);

CREATE TABLE receipt_reversal (
  receipt_id uuid PRIMARY KEY REFERENCES receipt (id),
  reason text NOT NULL CHECK (length(btrim(reason)) >= 3),
  reversed_by text NOT NULL,
  reversed_at timestamptz NOT NULL DEFAULT now(),
  journal_entry_id uuid NOT NULL UNIQUE REFERENCES journal_entry (id),
  txid bigint NOT NULL DEFAULT txid_current()
);

CREATE TABLE loan_payment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id uuid NOT NULL REFERENCES loan (id),
  ledger_n integer NOT NULL CHECK (ledger_n > 0),
  pay_date date NOT NULL,
  amount monto NOT NULL,
  ref text NOT NULL DEFAULT '',
  receipt_id uuid REFERENCES receipt (id),
  reversal_receipt_id uuid REFERENCES receipt_reversal (receipt_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT anulacion_del_mismo_recibo CHECK (reversal_receipt_id IS NULL OR reversal_receipt_id = receipt_id)
);
CREATE INDEX loan_payment_loan_idx ON loan_payment (loan_id);

/* ───────── Cuenta de ahorro del socio (solo inserción; la anulación marca, no borra) ───────── */
CREATE TABLE savings_move (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member (id),
  move_date date NOT NULL,
  kind tipo_mov_ahorro NOT NULL,
  amount monto NOT NULL,
  note text NOT NULL DEFAULT '',
  ref text NOT NULL DEFAULT '',
  source origen_dato NOT NULL,
  closing_id uuid REFERENCES closing (id),
  receipt_id uuid REFERENCES receipt (id),
  command_id uuid,
  reversal_receipt_id uuid REFERENCES receipt_reversal (receipt_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dividendo_de_un_cierre CHECK (kind <> 'DIVIDENDO' OR closing_id IS NOT NULL OR source = 'IMPORTADO'),
  CONSTRAINT anulacion_del_mismo_recibo CHECK (reversal_receipt_id IS NULL OR reversal_receipt_id = receipt_id)
);
CREATE INDEX savings_move_member_idx ON savings_move (member_id, move_date);

/* ───────── Idempotencia y correlativos ───────── */
CREATE TABLE idempotency_key (
  scope text PRIMARY KEY CHECK (length(scope) <= 300),
  user_id uuid REFERENCES app_user (id),
  command text NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  command_id uuid NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT now(),
  response jsonb
);

CREATE TABLE counter (
  name text PRIMARY KEY CHECK (name ~ '^[a-z_]+(:[0-9]{4})?$'),
  value bigint NOT NULL CHECK (value >= 0)
);

/* ───────── Auditoría (solo inserción, encadenada por hash) e historial de cambios ───────── */
CREATE TABLE audit_log (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL,
  actor_user_id uuid,
  actor_role rol_usuario,
  action text NOT NULL CHECK (action ~ '^[a-z_]+(\.[a-z_]+)+$'),
  entity text NOT NULL,
  entity_id text NOT NULL,
  result resultado_auditoria NOT NULL DEFAULT 'OK',
  reason text,
  correlation_id uuid,
  detail jsonb CHECK (detail IS NULL OR jsonb_typeof(detail) = 'object'),
  chain_pos bigint UNIQUE,
  prev_hash hash_sha256,
  hash hash_sha256 NOT NULL,
  -- Nunca contraseñas, tokens, secretos ni cadenas de conexión en la bitácora.
  CONSTRAINT sin_secretos CHECK (detail IS NULL OR detail::text !~* '"[a-z_]*(password|passwd|token|secret|api_key|connection_string|database_url)[a-z_]*"\s*:'),
  CONSTRAINT denegado_con_motivo CHECK (result = 'OK' OR reason IS NOT NULL)
);
CREATE INDEX audit_log_at_idx ON audit_log (at);
CREATE INDEX audit_log_entidad_idx ON audit_log (entity, entity_id);

CREATE TABLE row_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  table_name text NOT NULL,
  row_pk text NOT NULL,
  op char(1) NOT NULL CHECK (op IN ('U', 'D')),
  old_row jsonb NOT NULL,
  new_row jsonb,
  txid bigint NOT NULL DEFAULT txid_current(),
  actor_user_id uuid
);
CREATE INDEX row_history_fila_idx ON row_history (table_name, row_pk);

/* ───────── Documentos auxiliares sin valor financiero (informe de importación, bitácora de recordatorios) ───────── */
CREATE TABLE aux_document (
  path text PRIMARY KEY CHECK (path ~ '^state/(import|reminders)/[a-z0-9_.-]+$'),
  content jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
