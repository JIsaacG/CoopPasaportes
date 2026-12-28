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

- Proyecto y rama pendientes de configurar. Las credenciales irán en `.env.neon` (secreta).
- Esquema: `coopasaportes` (15 migraciones en `apps/api/db/migrations/`). Roles: `coopasaportes_app` (aplicación, sin BYPASSRLS), `coopasaportes_lectura` (auditoría, solo lectura), `coopasaportes_respaldo` (respaldos).
- Para trabajar en local sin base de datos: arrancar la API con `DATA_STORE=fs`.

## Despliegue (Vercel)

- `vercel.json` listo; `npm run build:vercel` empaqueta web + API en `.vercel/output`.
- Variables necesarias en Vercel: `NODE_ENV=production`, `DATA_STORE=postgres`, `DATABASE_URL_APP`, `SESSION_SECRET`, `PII_KEY`, `PII_INDEX_KEY`, `HOSTINGER_STORAGE_URL`, `HOSTINGER_STORAGE_TOKEN`. Ver `.env.example` para la lista completa.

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
