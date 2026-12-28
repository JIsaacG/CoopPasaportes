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
- Para trabajar en local sin base de datos: arrancar la API con `DATA_STORE=fs`.

## Comandos

- Instalar: `npm install`
- Pruebas: `npx vitest run`
- API local (filesystem): `cd apps/api && DATA_STORE=fs npx tsx src/server.ts`
- API local (PostgreSQL): `cd apps/api && DATA_STORE=postgres npx tsx --env-file=../../.env.neon src/server.ts`
- Web (dev): `cd apps/web && npx vite`
- Tipos: `npm run typecheck`
- Build web: `npm run build:web`
