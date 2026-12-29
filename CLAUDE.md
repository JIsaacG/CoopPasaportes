# COOPASAPORTES — instrucciones para trabajar en este repositorio

Sistema de la cooperativa de empleados de pasaportes COOPASAPORTES (socios, aportaciones de capital, crédito general y reportes). Monorepo npm: `apps/api` (Fastify), `apps/web` (React + Vite), `packages/contracts` y `packages/domain`. Interfaz y mensajes en español.

## Modelo de negocio

- **Único producto de crédito**: préstamo general (NORMAL).
  - Tasa de interés: **8 % anual para socios**, **10 % anual para no socios (clientes)**.
  - Interés mensual sobre saldo (método MENSUAL_SALDO).
- **Aportaciones de capital**: cuotas que los socios depositan; **no retirables** salvo al retirarse de la cooperativa (finiquito).
- **Socios** (aportan capital, reciben dividendos y pueden pedir préstamos al 8 %) y **Clientes** (solo préstamos al 10 %, necesitan un socio aval).
- Portal web para socios (consulta de cuenta, solicitud de préstamos, reporte de pagos) + panel administrativo.

## Requisitos de seguridad: obligatorios en todo cambio

- Autorización en el servidor para cada acción y registro; la base (RLS, restricciones) es una defensa adicional, no un sustituto.
- No afirmar que el sistema es "seguro", "certificado" o "listo para producción" porque compila o pasan pruebas.
- No usar datos reales de socios en pruebas, ejemplos ni salidas de herramientas, ni enviarlos a herramientas de IA. Las pruebas usan datos ficticios.
- No ejecutar cambios destructivos sobre producción. Cualquier escritura en producción requiere confirmación explícita.
- Nunca subir a Git secretos, expedientes, respaldos ni documentos de socios. `.env`, `.env.*`, `.neon` están ignorados.

## Neon (PostgreSQL)

- Proyecto `COOPASAPORTES` (`dark-cake-16018670`), región `aws-us-east-2`, rama `production` (`br-holy-leaf-bn3f1zyb`). Las credenciales están en `.env.neon` (secreta).
- Esquema: `coopasaportes` (15 migraciones en `apps/api/db/migrations/`). Roles: `coopasaportes_app` (aplicación, sin BYPASSRLS), `coopasaportes_lectura` (auditoría, solo lectura), `coopasaportes_respaldo` (respaldos).
- La rama de producción se llama `production` (no `main` como en COOMUDH). Los scripts aceptan ambos nombres y exigen `--confirmo-main` para cualquiera de los dos.
- Para trabajar en local sin base de datos: arrancar la API con `DATA_STORE=fs`.
- Al 29-dic-2026: **importación definitiva completada** — 33 afiliados reales, 1 préstamo, 14 recibos de aportación. Usuarios: `admincoopasaportes` (gerente) y `operador` (operador). MFA del personal desactivado (decisión del usuario).
- El `--ensayo` de `importar-excel.ts` no revierte datos en PostgreSQL (cada operación commitea por separado). Para limpiar: `vaciar.ts` + `aplicar.ts`.

## Despliegue (Vercel)

`vercel.json` listo; `npm run build:vercel` empaqueta web + API en `.vercel/output` (Build Output API v3: estática + función serverless Node 22).

### Pasos para vincular Vercel al repo

1. En [vercel.com](https://vercel.com) → New Project → Import `JIsaacG/CoopPasaportes`.
2. Framework: **Other** (no autodetectar); Build Command: `npm run build:vercel`; Output Directory: dejar vacío (el script escribe `.vercel/output` directamente); Install Command: `npm install --include=dev`.
3. Agregar las variables de entorno (sección siguiente) antes del primer despliegue.
4. Desplegar. El dominio generado (ej. `coopasaportes.vercel.app`) se usa como `APP_URL`.

### Variables de entorno en Vercel (Production)

| Variable | Valor | Notas |
|---|---|---|
| `NODE_ENV` | `production` | Vercel la pone por defecto |
| `DATA_STORE` | `postgres` | Obligatorio para usar Neon |
| `DATABASE_URL_APP` | cadena del pooler con login `coopasaportes_app` | La genera `aplicar.ts --guardar-en`; **nunca** la del propietario |
| `SESSION_SECRET` | >= 32 caracteres aleatorios | `node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"` |
| `SEAL_SECRET` | >= 32 caracteres (opcional) | Si falta usa SESSION_SECRET |
| `PII_KEY` | 32 bytes base64 | La genera `importar-excel.ts --guardar-en` o `sembrar.ts --guardar-en` |
| `PII_INDEX_KEY` | 32 bytes base64 | Idem |
| `HOSTINGER_STORAGE_URL` | URL https del bucket | Obligatorio en producción para adjuntos |
| `HOSTINGER_STORAGE_TOKEN` | Token de acceso | Idem |
| `APP_URL` | `https://<dominio>.vercel.app` | Para enlaces en correos |
| `CRON_SECRET` | cadena aleatoria | Protege `/api/cron/reminders` |
| `CORS_ORIGINS` | `https://<dominio>.vercel.app` | Orígenes CORS permitidos |

**Opcionales** (correo SMTP): `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`.

**Nota sobre Hostinger**: `HOSTINGER_STORAGE_URL` y `HOSTINGER_STORAGE_TOKEN` son obligatorios cuando `NODE_ENV=production`. Sin ellos el servidor no arranca (`config.ts` lo exige). Si la cooperativa **aún no tiene Hostinger**, la única alternativa temporal es `NODE_ENV=development`, que desactiva la validación de adjuntos pero permite arrancar. Apenas se tenga Hostinger, cambiar a `NODE_ENV=production`.

## Inicio de la base de datos (nuevo entorno)

1. Crear proyecto en Neon, copiar cadenas de conexión a `.env.neon`.
2. Aplicar migraciones: `cd apps/api && npx tsx --env-file=../../.env.neon src/db/aplicar.ts --guardar-en ../../.env.neon`.
3. Importar datos reales desde el Excel de la caja de ahorro (ensayo primero, luego definitivo):
   - Ensayo: `cd apps/api && npx tsx --env-file=../../.env.neon src/db/importar-excel.ts --archivo <ruta-al-excel> --guardar-en ../../.env.neon --sin-mfa --ensayo`
   - Definitivo (solo en main): `cd apps/api && npx tsx --env-file=../../.env.neon src/db/importar-excel.ts --archivo <ruta-al-excel> --guardar-en ../../.env.neon --sin-mfa --confirmo-main`
   - Alternativa con datos ficticios: `cd apps/api && npx tsx --env-file=../../.env.neon src/db/sembrar.ts --guardar-en ../../.env.neon --sin-mfa`.
4. API local contra Neon: `cd apps/api && DATA_STORE=postgres npx tsx --env-file=../../.env.neon src/server.ts`.

## Comandos

- Instalar: `npm install`
- Pruebas: `npx vitest run` (todas) · `npx vitest run apps/api/src/db/schema.test.ts` (esquema, PGlite embebido)
- API local (filesystem): `cd apps/api && DATA_STORE=fs npx tsx src/server.ts`
- API local (PostgreSQL): `cd apps/api && DATA_STORE=postgres npx tsx --env-file=../../.env.neon src/server.ts`
- Web (dev): `cd apps/web && npx vite`
- Tipos: `npm run typecheck`
- Build web: `npm run build:web`
- Build Vercel: `npm run build:vercel`
