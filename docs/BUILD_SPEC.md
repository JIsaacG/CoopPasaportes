# coopasaportes — Especificación de construcción (resumen técnico para agentes)

Fuente funcional: `../SDD_coopasaportes_WEB_GITHUB_PAGES_CLAUDE_CODE.md` (leer secciones indicadas). Contratos tipados: `packages/contracts/src/index.ts` (NO cambiar sin avisar; si falta algo, añadir de forma compatible y dejarlo anotado en tu informe final).

## Arquitectura (monorepo npm workspaces, TypeScript estricto, ESM)
```
packages/contracts   zod + tipos compartidos (hecho)
packages/domain      motor financiero PURO (decimal.js), sin I/O
apps/api             Fastify + persistencia por adaptador + comandos puros
apps/web             React + Vite + TS, navegación por hash (compatible GitHub Pages)
```
Capas API: `routes → command handlers (puros: estado+comando → cambios) → CommandExecutor (idempotencia, reintento por conflicto) → DataStore (interfaz)`.

### DataStore (adaptador de persistencia — SDD §13–14)
```ts
interface DataStore {
  head(): Promise<string>;                                   // revisión actual (SHA/contador)
  readAll(rev?: string): Promise<{ rev: string; files: Map<string,string> }>; // archivos JSON de la "rama de datos"
  commit(a: { expectedRev: string; changes: Record<string, string|null>; message: string }): Promise<{ rev: string }>; // atómico, lanza ConflictError si expectedRev != head
}
```
Implementaciones: `FsDataStore` (por defecto; directorio `.data/`, un commit = escribir cambios + manifiesto de revisión de forma atómica con archivo temporal+rename y registro de historial `.data/_history/<rev>.json`), `MemoryDataStore` (tests) y `GithubDataStore` (API Git objects: blobs→tree con `base_tree`→commit→`PATCH ref force:false`; probado con `fetch` simulado). Selección por `DATA_STORE=fs|github`.
Diseño de archivos (SDD §13.3): `config/settings.json`, `config/products/<id>.json`, `config/access/<user-id>.json`, `state/members/<id>.json`, `state/loans/<id>.json`, `state/treasury/<id>.json`, `state/obligations/<period>.json`, `indexes/members.json`, `indexes/idempotency.json`, `events/<yyyy-mm>/<command-id>.json`, `journals/<yyyy-mm>/<event-id>.json`, `receipts/<yyyy-mm>/<id>.json`, `audit/<yyyy-mm>.json`, `counters.json`. Importes siempre cadenas decimales.

### Reglas innegociables
- Dinero con `decimal.js` (precision ≥ 28, `ROUND_HALF_UP`), 2 decimales visibles. Nunca `number` para dinero.
- El servidor recalcula todo; el cliente solo previsualiza.
- Idempotencia por `idempotency_key` (mismo key+mismo contenido → mismo resultado; distinto contenido → 409).
- Nunca borrar movimientos confirmados; reversos por evento inverso con motivo.
- Cada comando monetario: evento + asiento balanceado (débitos = créditos) + auditoría + saldos, en UN commit.
- **Tasas de interés y gastos administrativos NO están en código**: viven en `ProductVersion` (`annual_nominal_rate`, `fees[]`, `late_interest`), se editan solo en BORRADOR, `approve`→`activate` las congela; cada préstamo guarda un snapshot (`Loan.contract`) y cambiar la configuración NO altera préstamos existentes. Un producto con `annual_nominal_rate === null`, o sin límites de monto/plazo, no se puede activar. Tasa 0 es válida (distinto de null).
- Estado/producto ACTIVE solo uno por `product_code`. Nueva versión = copia a BORRADOR con `version+1`.
- Permisos por acción en la API (`ROLE_PERMISSIONS`), nunca solo ocultar botones.
- Mostrar siempre indicador «ENTORNO DE PRUEBAS — DATOS FICTICIOS».

## packages/domain — API pública requerida (`src/index.ts`)
```ts
import type { ProductVersion, FeeRule, Simulation, ScheduleRow, InterestBasis, AmortMethod, Frequency } from '@coopasaportes/contracts';
export const ALGORITHM_VERSION: string;
export function money(v: string|number|Decimal): Decimal; export function fmt(v: string): string;          // "10000.00"; formato visual "L 10,000.00" en web
export function percentToFraction(pct: string): string;                                                   // "12" -> "0.12"
export function fractionToPercent(f: string): string;                                                     // "0.12" -> "12"
export function computeFees(fees: FeeRule[], principal: string, outstanding?: string): { code; name; amount: string; timing }[]; // FIXED/PERCENT, min/max, solo enabled
export function buildSchedule(p: { principal: string; annualRate: string; basis: InterestBasis; method: AmortMethod; frequency: Frequency; installments: number; disbursementDate: string; firstDueDate: string; fees: FeeRule[] }): Simulation;
export function simulate(product: ProductVersion, i: { principal: string; installments?: number; disbursementDate: string; firstDueDate?: string; rateOverride?: string }): Simulation; // valida límites del producto; lanza DomainError con code
export function addMonthsKeepAnchor(date: string, months: number, anchorDay: number, endOfMonth: boolean): string;
export function validateProductForActivation(p: ProductVersion): string[];       // lista de campos faltantes ("Tasa de interés pendiente de configurar", etc.)
export function accrueInterest(args: { outstandingPrincipal: string; from: string; to: string; annualRate: string; basis: InterestBasis; periodDays?: number }): string; // [from,to) ACT/365
export function lateInterest(args: { overduePrincipal: string; dueDate: string; asOf: string; graceDays: number; annualRate: string }): string; // simple ACT/365 sobre capital vencido, sin interés sobre interés
export function allocatePayment(args: { amount: string; due: { fees: string; late: string; interest: string; capital: string } }): { fees; late; interest; capital; excess: string }; // orden: gastos → mora → interés → capital
export function payoffQuote(args: { principalOutstanding: string; accruedInterest: string; dueFees: string; lateDue: string }): { total: string; parts: Record<string,string> }; // NO incluye intereses futuros
export class DomainError extends Error { code: string; fields?: Record<string,string> }
```
Referencias obligatorias de prueba (SDD §8.12, valores exactos, tabla A completa fila por fila): A cuota nivelada 10 000 al 12 % / 12 cuotas PERIODIC_PRORATA → cuota 888.49, última 888.47, interés total 661.86, total 10 661.86; B tasa cero 1000/3 → 333.33, 333.33, 333.34; C capital constante 1200/3 al 1 % por período → pagos 412.00, 408.00, 404.00 (usa annualRate=0.12 mensual); D navideño pago único 5000, 12 %, ACT_365_FIXED, 2026-10-16→2026-12-15 → 60 días, interés 98.63, pago final 5098.63. Casos extra: gastos FIXED/PERCENT deducidos al desembolso (neto = principal − gastos, la cuota NO cambia), PER_INSTALLMENT (suma a cada cuota; `payment = capital+interest+fees`), AT_MATURITY, min/max de gasto, cambiar tasa produce otra simulación sin tocar la anterior, fin de mes/febrero, capital suma exactamente el principal, último saldo 0.00, hash determinista del cronograma (sha256 hex vía `node:crypto` o implementación equivalente isomórfica — debe funcionar en navegador: usa una función hash JS pura pequeña).

## apps/api — requisitos
- Fastify 5 + `@fastify/cors` (orígenes de `CORS_ORIGINS`) + `@fastify/rate-limit`; puerto `PORT` (def. 8787). Validación de entrada con zod de contracts. Errores `{code,message,fields?}`.
- Auth: usuario+contraseña con scrypt (`node:crypto`), sesión por token firmado HMAC (`SESSION_SECRET`, expira 8 h) en `Authorization: Bearer`; bloqueo/rate-limit en login (5 intentos/15 min por usuario+IP); `must_change_password`. Contraseñas NUNCA en JSON de datos en claro.
- **Seed** (`npm run seed -w @coopasaportes/api`, idempotente, no pisa datos si existen salvo `--reset` en entorno de prueba): ajustes, cuentas CAJA/BANCO de prueba, usuario **`admincoopasaportes` (contraseña en el seed)** con rol GERENTE + permiso extra `users.manage` (cuenta de revisión; `must_change_password=false`; documentar que debe cambiarse), y datos DEMO claramente ficticios: ~12 afiliados sintéticos (DNI `0000-0000-00001`…, correos `@example.invalid`), tres productos (NORMAL, RAPIDO, NAVIDENO) con **tasas y gastos administrativos de demostración** ACTIVOS marcados "VALORES DE DEMOSTRACIÓN — configurar con reglamento real" (ej. NORMAL 12 %, gasto admin 2 % deducido; RAPIDO 18 %, gasto fijo L 100; NAVIDENO ACT/365 pago único 12 %), aportación L 500, obligaciones del mes, un préstamo desembolsado con un pago parcial, y un segundo en solicitud. El seed del demo debe poder omitirse con `--empty`.
- Comandos (ver `API_ROUTES`), cada uno con permiso exigido, auditoría y, si mueve dinero, asiento: crear/actualizar/activar afiliado (duplicado por `doc_key` normalizado → 409; cupo `max_active_members`), cambio de estado, generar obligaciones (idempotente por período), recibo multilínea (aportación/préstamo; aplica con `allocatePayment`; asiento; saldo a favor NO se permite en MVP: exceso → 422), productos CRUD/versionado (aprobar/activar/retirar con `validateProductForActivation`), simular, solicitar (revalida elegibilidad: afiliado ACTIVO, límites del producto, nº máx. de préstamos, garantía sobre aportaciones libres, campaña navideña vigente), aprobar/rechazar (congela `contract`, reserva garantía, doble aprobación opcional), desembolsar (una sola vez; cuenta con fondos; neto = principal − gastos DEDUCTED; asientos: cartera Dr principal / Caja Cr neto / Ingreso por gastos administrativos Cr gastos), reverso de recibo si no hay dependencias posteriores, pago anticipado/liquidación (`payoffQuote`), dashboard y reportes (portfolio, caja, aportaciones esperadas vs recibidas separadas), auditoría, usuarios (solo `users.manage`), `backup/export` (JSON completo).
- Devengo: función `accrueLoanThrough(state, loan, date)` idempotente y se invoca antes de cobrar/liquidar/consultar.
- Tests (vitest, `MemoryDataStore`): idempotencia, conflicto de dos escritores concurrentes (el segundo revalida), permisos (operador no aprueba), producto sin tasa no se activa, cambio de tasa no altera préstamo existente, asientos balanceados, login seed `admincoopasaportes`.

## apps/web — requisitos
- React 18 + Vite 5 + TS, **navegación por hash**, `base` configurable por `VITE_BASE`. Variable pública `VITE_API_URL`. Sin `localStorage` para datos de negocio (token solo en memoria + `sessionStorage` opcional de sesión; preferencias de UI sí en localStorage).
- UI/UX en español, sobria y profesional (cooperativa): paleta azul/verde profundo, tipografía del sistema, tokens CSS en `:root` con modo oscuro, contraste AA, responsive (sidebar → barra inferior/menú en móvil), formularios con etiquetas y errores junto al campo, botón de envío deshabilitado durante el envío, valores `L 10,000.00`, fechas legibles, banner permanente «ENTORNO DE PRUEBAS — DATOS FICTICIOS», estados vacíos y de carga.
- Pantallas: Login · Inicio (indicadores separados, alertas) · Afiliados (búsqueda por nombre/identidad/RTN/código, alta, perfil con pestañas Resumen/Datos/Aportaciones/Créditos/Historial) · Aportaciones (pendientes, cobro, historial) · Créditos (solicitudes, simulador con tabla de amortización y desglose de gastos/neto a recibir, aprobar/rechazar/desembolsar, detalle con cronograma y saldos, liquidación) · Cobros (recibo multilínea con distribución visible y confirmación con efecto antes de enviar; tras confirmar: folio y saldo) · Caja y bancos (cuentas, movimientos/asientos) · Reportes (cartera, caja, aportaciones; export CSV con neutralización de fórmulas) · **Configuración**: *Productos de crédito* (lista por versión y estado; editor de borrador con **tasa de interés en % anual**, **gastos administrativos (agregar/quitar/editar reglas: nombre, fijo o %, base, momento de cobro, mín/máx)**, mora, plazos, montos, garantía, campaña navideña; vista previa en vivo con el simulador del dominio; aprobar → activar → nueva versión; inmutabilidad visible), *Ajustes generales*, *Usuarios*, *Bitácora*, *Respaldo* (descarga export).
- Importar cálculos de `@coopasaportes/domain` solo para previsualización; el servidor es la autoridad.

## Verificación esperada
`npm test` verde; `npm run seed`; `npm run dev:api` + `npm run dev:web`; login con `admincoopasaportes``; recorrido: editar tasa y gasto admin de un producto → nueva versión → activar → simular → solicitar → aprobar → desembolsar → cobrar.
