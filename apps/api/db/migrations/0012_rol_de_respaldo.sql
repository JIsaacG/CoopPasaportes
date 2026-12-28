-- 0012 · Rol de solo lectura para el respaldo nocturno (pg_dump), requisito 9 (docs/seguridad/RESPALDOS.md).
-- Decisión del usuario (19-nov-2026): cada noche un trabajo de GitHub Actions copia la base completa y los adjuntos, los cifra
-- y los sube a su Google Drive. El trabajo NO entra como propietario: usa un login creado por SQL (src/db/neon.ts,
-- ensureBackupLogin) que es miembro de este grupo, con BYPASSRLS (pg_dump se niega a copiar tablas que RLS filtraría; el
-- atributo no se hereda por pertenencia, por eso va en el login y no aquí) y con transacciones de solo lectura por omisión.
-- El grupo solo tiene SELECT y audit_verify(): no inserta, no cambia, no borra y no abre sesiones de la aplicación.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'coopasaportes_respaldo') THEN
    CREATE ROLE coopasaportes_respaldo NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA coopasaportes TO coopasaportes_respaldo;
GRANT SELECT ON ALL TABLES IN SCHEMA coopasaportes TO coopasaportes_respaldo;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA coopasaportes TO coopasaportes_respaldo;
GRANT SELECT ON public.coopasaportes_schema_migrations TO coopasaportes_respaldo;
-- Verificar la cadena de la bitácora al respaldar y guardar su último hash fuera de Neon (copia externa, BASE_DE_DATOS.md §4).
GRANT EXECUTE ON FUNCTION audit_verify() TO coopasaportes_respaldo;
-- Las tablas y secuencias de migraciones futuras también entran en el respaldo sin otra migración.
ALTER DEFAULT PRIVILEGES IN SCHEMA coopasaportes GRANT SELECT ON TABLES TO coopasaportes_respaldo;
ALTER DEFAULT PRIVILEGES IN SCHEMA coopasaportes GRANT SELECT ON SEQUENCES TO coopasaportes_respaldo;
