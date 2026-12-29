-- 0016 · Activación del portal de socios: cada socio activa su cuenta una sola vez con su identidad + OTP por correo.
-- Un intento fallido o exitoso bloquea la activación; solo un administrador puede desbloquearla.

-- Estado de activación por afiliado: null = nunca intentó, fecha = bloqueado desde ese momento.
ALTER TABLE member ADD COLUMN activation_locked_at timestamptz DEFAULT NULL;
ALTER TABLE member ADD COLUMN activation_locked_reason text DEFAULT NULL;
GRANT SELECT (activation_locked_at, activation_locked_reason), UPDATE (activation_locked_at, activation_locked_reason) ON member TO coopasaportes_app;

-- OTP de activación (temporal, se borra al completar o expirar).
CREATE TABLE activation_otp (
  member_id uuid PRIMARY KEY REFERENCES member (id),
  email text NOT NULL CHECK (email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  otp_hash hash_sha256 NOT NULL,
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);
COMMENT ON TABLE activation_otp IS 'OTP pendiente de verificación para la activación del portal. Se borra al completar, expirar o bloquear.';

GRANT SELECT, INSERT, UPDATE, DELETE ON activation_otp TO coopasaportes_app;

-- Limpiar OTPs expirados (se puede llamar periódicamente).
CREATE FUNCTION limpiar_otps_expirados() RETURNS integer LANGUAGE sql AS $$
  WITH deleted AS (DELETE FROM activation_otp WHERE expires_at < now() RETURNING 1)
  SELECT count(*)::integer FROM deleted
$$;
GRANT EXECUTE ON FUNCTION limpiar_otps_expirados() TO coopasaportes_app;
