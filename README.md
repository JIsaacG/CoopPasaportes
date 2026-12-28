# coopasaportes

**coopasaportes** es un sistema interno de **pruebas** para la gestión de una cooperativa: afiliados, aportaciones, productos de crédito, préstamos, cobros, caja y reportes.

> **ENTORNO DE PRUEBAS — DATOS FICTICIOS.** Este proyecto no debe usarse con datos ni dinero reales. GitHub Pages no es apto para operaciones financieras reales (ver `SDD_coopasaportes_WEB_GITHUB_PAGES_CLAUDE_CODE.md`, sección 13.2).

## Arquitectura

Monorepo con npm workspaces y TypeScript estricto:

| Paquete | Responsabilidad |
|---|---|
| `packages/contracts` | Esquemas zod y tipos compartidos entre API y web |
| `packages/domain` | Motor financiero puro (decimal.js): amortizaciones, gastos, mora, aplicación de pagos |
| `apps/api` | API Fastify: autenticación, permisos, comandos, persistencia |
| `apps/web` | Interfaz React + Vite, navegación por hash (compatible con GitHub Pages) |

Especificación técnica para agentes: [`docs/BUILD_SPEC.md`](docs/BUILD_SPEC.md). Requisitos funcionales: `SDD_coopasaportes_WEB_GITHUB_PAGES_CLAUDE_CODE.md`.

## Ejecutar en local

Requisitos: Node.js 22 o superior.

```bash
npm install
npm run seed        # carga datos de demostración (idempotente)
npm run dev:api     # API en http://localhost:8787
npm run dev:web     # interfaz en http://localhost:5173
```

Abrir **http://localhost:5173** en el navegador.

Pruebas: `npm test`.

## Cuenta de revisión

| Campo | Valor |
| Usuario | `admincoopasaportes` |
| Contraseña | La definida en el seed (`apps/api/src/seed/seed.ts`); cámbiela al primer ingreso |

Esta cuenta es **solo para revisión**. **Debe cambiarse o eliminarse antes de compartir** el sistema con cualquier persona.

## Configuración de tasas y gastos

- Las **tasas de interés** y los **gastos administrativos** de los préstamos son **configurables** en **Configuración → Productos de crédito**. No están fijados en el código.
- Los valores sembrados por `npm run seed` son **de demostración** (marcados «VALORES DE DEMOSTRACIÓN»). Deben reemplazarse por los del reglamento real antes de usar el sistema para cualquier fin.

## Datos ficticios y límites

- Todos los afiliados, identidades, correos (`@example.invalid`) y documentos son **ficticios**.
- GitHub Pages solo publica la interfaz estática. No es apto para dinero real ni para transacciones sensibles.
- Antes de operar con datos reales se requiere migración a una infraestructura adecuada (sección 13.8 del SDD).

## Secretos

Las variables de la API y las reglas sobre secretos están en [`docs/CONFIGURACION_API_SECRETOS.md`](docs/CONFIGURACION_API_SECRETOS.md). Nunca se deben poner secretos en el código, en el bundle de la web ni en el repositorio.
