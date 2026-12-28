/** Formato visual. El dinero es siempre una cadena decimal; aquí NO se hace aritmética con number. */
const group = (s: string): string => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

export function formatMoney(v: string | null | undefined): string {
  if (v === null || v === undefined || v === '') return '—';
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(v).trim());
  if (!m) return String(v);
  const sign = m[1] ?? '';
  const whole = m[2] ?? '0';
  const frac = m[3] ?? '';
  if (frac.length > 2) {
    // Redondeo visual half-up sobre cadena (el servidor es la autoridad)
    const keep = frac.slice(0, 2);
    let digits = whole + keep;
    if (Number(frac[2]) >= 5) digits = (BigInt(digits) + 1n).toString();
    digits = digits.padStart(3, '0');
    return `${sign}L ${group(digits.slice(0, -2))}.${digits.slice(-2)}`;
  }
  return `${sign}L ${group(whole)}.${frac.padEnd(2, '0')}`;
}

/** Aritmética de dinero en centavos (BigInt): nunca punto flotante. */
export const toCents = (s: string): bigint => {
  const neg = s.trim().startsWith('-');
  const [a = '0', b = ''] = s.trim().replace('-', '').split('.');
  const c = BigInt(a || '0') * 100n + BigInt((b + '00').slice(0, 2));
  return neg ? -c : c;
};
export const fromCents = (c: bigint): string => {
  const neg = c < 0n;
  const s = (neg ? -c : c).toString().padStart(3, '0');
  return `${neg ? '-' : ''}${s.slice(0, -2)}.${s.slice(-2)}`;
};
export const sumMoney = (values: (string | null | undefined)[]): string => fromCents(values.reduce<bigint>((t, v) => t + (v ? toCents(v) : 0n), 0n));

export const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})/;
/** «16 de octubre de 2026». */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const m = ISO_DATE.exec(iso);
  if (!m) return iso;
  return `${Number(m[3])} de ${MONTHS[Number(m[2]) - 1] ?? m[2]} de ${m[1]}`;
}
/** «16 oct 2026»: para tablas con muchas columnas. */
export function formatDateShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const m = ISO_DATE.exec(iso);
  if (!m) return iso;
  return `${Number(m[3])} ${(MONTHS[Number(m[2]) - 1] ?? m[2] ?? '').slice(0, 3)} ${m[1]}`;
}
/** «viernes, 16 de octubre de 2026». */
export function formatDateWithWeekday(iso: string): string {
  const m = ISO_DATE.exec(iso);
  if (!m) return iso;
  const wd = WEEKDAYS[new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay()] ?? '';
  return `${wd}, ${formatDate(iso)}`;
}
/** «2026-10» -> «octubre de 2026». */
export function periodLabel(period: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(period);
  return m ? `${MONTHS[Number(m[2]) - 1] ?? m[2]} de ${m[1]}` : period;
}
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${formatDate(localDateIso(d))}, ${d.toLocaleTimeString('es-HN', { hour: '2-digit', minute: '2-digit' })}`;
}
/** Fecha local del equipo (AAAA-MM-DD) de un instante; no la de UTC, que a la noche ya es el día siguiente. */
export function localDateIso(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
/** Fecha de trabajo fija del servidor (demostración con datos históricos). Se carga al iniciar sesión. */
let workingDay: string | null = null;
export function setWorkingDay(d: string | null | undefined): void { workingDay = d ?? null; }
export const isFixedWorkingDay = (): boolean => workingDay !== null;
/** Hoy para el negocio: la fecha fija de la demostración si existe; si no, la fecha del equipo. */
export function todayIso(): string {
  return workingDay ?? localDateIso(new Date());
}
/** El recibo lleva una fecha distinta al día en que se registró (la cambiaron en «Opciones avanzadas»). */
export function isCustomReceiptDate(r: { business_date: string; created_at: string }): boolean {
  const registered = new Date(r.created_at);
  if (Number.isNaN(registered.getTime())) return false;
  // En la demostración con fecha fija, el día de trabajo es la fecha fija, no la del reloj.
  return r.business_date.slice(0, 10) !== (workingDay ?? localDateIso(registered));
}
export function addMonthsIso(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const total = m - 1 + months;
  const ny = y + Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12;
  const last = new Date(ny, nm + 1, 0).getDate();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${ny}-${p(nm + 1)}-${p(Math.min(d, last))}`;
}
export function fullName(m: { first_names: string; last_names: string }): string {
  return `${m.first_names} ${m.last_names}`.trim();
}
/** Primer nombre sin paréntesis técnicos, para saludar: «Cuenta de revisión (Gerencia)» -> «Cuenta de revisión». */
export function greetingName(display: string | undefined): string {
  return (display ?? '').replace(/\s*\([^)]*\)/g, '').trim();
}

/** Texto -> decimal válido (acepta comas de miles). Devuelve null si no es válido. */
export function parseDecimalInput(s: string): string | null {
  const t = s.trim().replace(/,/g, '');
  return /^\d+(\.\d+)?$/.test(t) ? t : null;
}

/** CSV con neutralización de inyección de fórmulas (=, +, -, @, tab, CR). */
export function toCsv(rows: Record<string, unknown>[], columns?: string[]): string {
  const cols = columns ?? Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  const esc = (v: unknown): string => {
    let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\r\n');
}
export function downloadFile(name: string, content: string, mime = 'text/csv;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Etiquetas en lenguaje sencillo. Los términos contables solo aparecen en «Más opciones». */
export const LABELS: Record<string, string> = {
  GERENTE: 'Gerente', OPERADOR: 'Operador', CONSULTA: 'Solo consulta', ADMIN_TECNICO: 'Administrador técnico',
  DRAFT: 'En preparación', APPROVED: 'Aprobada', ACTIVE: 'En uso', RETIRED: 'Reemplazada',
  NORMAL: 'Regular', RAPIDO: 'Eventual (General)', aportaciones: 'Con aportaciones', MORA: 'Reestructura por mora',
  SOCIO: 'Socio', CLIENTE: 'Cliente (no socio)', MENSUAL_SALDO: 'Mensual sobre el saldo (coopasaportes)',
  APORTE: 'Aporte', RETIRO: 'Retiro', DIVIDENDO: 'Dividendo capitalizado', RETIRO_aportaciones: 'Retiro de aportaciones', aportaciones_AHORRO: 'aportaciones',
  COBRADO: 'Interés cobrado', CAUSADO: 'Interés causado', IMPORTADO: 'Importado del respaldo', SISTEMA: 'Registrado en el sistema', CONFIRMADO: 'Confirmado',
  MONTHLY: 'Mensual', BIWEEKLY: 'Quincenal', SINGLE: 'Un solo pago',
  LEVEL_PAYMENT: 'Cuota igual cada mes', CONSTANT_CAPITAL: 'Abono fijo al préstamo', BULLET: 'Un solo pago al final',
  PERIODIC_PRORATA: 'Por período', ACT_365_FIXED: 'Días reales',
  FIXED: 'Monto fijo', PERCENT: 'Porcentaje del préstamo',
  PRINCIPAL: 'Monto del préstamo', OUTSTANDING: 'Saldo del préstamo',
  DEDUCTED_AT_DISBURSEMENT: 'Al entregar el dinero', PER_INSTALLMENT: 'En cada cuota', AT_MATURITY: 'Al final',
  BORRADOR: 'Falta activar', ACTIVO: 'Activo', SUSPENDIDO: 'Suspendido', RETIRO_EN_TRAMITE: 'Retiro en trámite', RETIRADO: 'Retirado', FALLECIDO: 'Fallecido',
  SOLICITADO: 'Por decidir', EN_REVISION: 'En revisión', APROBADO: 'Aprobado, falta entregar el dinero', RECHAZADO: 'Rechazado', DESISTIDO: 'Cancelado por la persona',
  APROBACION_VENCIDA: 'Aprobación vencida', DESEMBOLSADO: 'Vigente', CANCELADO_POR_PAGO: 'Pagado completo', ANULADO: 'Anulado (carga con error)',
  PENDIENTE: 'Pendiente', PARCIAL: 'Pago parcial', PAGADA: 'Pagada',
  EFECTIVO: 'Efectivo', DEPOSITO: 'Depósito', TRANSFERENCIA: 'Transferencia', OTRO: 'Otro',
  CONTRIBUTION: 'Aportación', FEES: 'Gastos administrativos', LATE: 'Recargo por atraso', INTEREST: 'Intereses', CAPITAL: 'Abono al préstamo', SURPLUS: 'Sobrante a favor de la cooperativa',
  CAJA: 'Caja', BANCO: 'Banco',
  DNI: 'Tarjeta de identidad', PASAPORTE: 'Pasaporte', CARNET_RESIDENTE: 'Carnet de residente'};
export const label = (k: string | null | undefined): string => (k ? LABELS[k] ?? k : '—');

/** Acciones de la bitácora en palabras (el código técnico se conserva solo en el detalle). */
export const ACTION_LABELS: Record<string, string> = {
  'auth.login': 'Entró al sistema', 'backup.export': 'Descargó una copia de seguridad',
  'member.create': 'Se agregó un afiliado', 'member.activate': 'Se activó un afiliado', 'member.status': 'Cambió el estado de un afiliado',
  'member.update': 'Se corrigieron datos de un afiliado', 'member.document.upload': 'Se guardó una foto o documento', 'member.document.delete': 'Se quitó una foto o documento',
  'loan.request': 'Se envió una solicitud de préstamo', 'loan.approve': 'Se aprobó un préstamo', 'loan.approve.first': 'Primera aprobación de un préstamo',
  'loan.reject': 'Se rechazó una solicitud', 'loan.disburse': 'Se entregó el dinero de un préstamo',
  'loan.draw': 'Se entregó otra parte de un préstamo', 'loan.draw_reverse': 'Se anuló una entrega de un préstamo', 'loan.draws_close': 'Se dejó de entregar lo que faltaba de un préstamo',
  'receipt.create': 'Se registró un pago', 'receipt.reverse': 'Se anuló un recibo',
  'contributions.generate': 'Se prepararon las aportaciones del mes', 'accrual.run': 'Se actualizaron los intereses acumulados',
  'product.create': 'Se creó un tipo de préstamo', 'product.update': 'Se cambió la tasa o los gastos', 'product.new_version': 'Se preparó un cambio de tasa o gastos',
  'product.approve': 'Se aprobó un cambio de tasa o gastos', 'product.activate': 'Entró en uso un cambio de tasa o gastos', 'product.retire': 'Se dejó de usar un tipo de préstamo',
  'settings.update': 'Se cambiaron los ajustes', 'reminders.sent': 'Se enviaron recordatorios de pago por correo', 'account.create': 'Se creó una cuenta de caja o banco',
  'account.merge': 'Se unificaron cuentas de caja o banco', 'account.transfer': 'Se trasladó dinero entre cuentas',
  'movement.review': 'Se revisaron movimientos de la bitácora',
  'savings.withdraw': 'Se registró un retiro de ahorro', 'member.liquidate': 'Se liquidó a un socio', 'closing.confirm': 'Se cerró un período y se capitalizaron los dividendos',
  'import.historical': 'Se cargaron los datos históricos del respaldo',
  'user.create': 'Se creó un usuario', 'user.update': 'Se cambió un usuario', 'user.password_change': 'Se cambió una contraseña'};
export const actionLabel = (a: string): string => ACTION_LABELS[a] ?? 'Otro cambio en el sistema';

/* ───── Monto en letras (documentos de préstamo): «10000.50» → «DIEZ MIL LEMPIRAS CON 50/100» ───── */
const U_WORDS = ['CERO', 'UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE',
  'DIECISÉIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE', 'VEINTE', 'VEINTIUNO', 'VEINTIDÓS', 'VEINTITRÉS', 'VEINTICUATRO', 'VEINTICINCO', 'VEINTISÉIS',
  'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE'];
const D_WORDS = ['', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
const C_WORDS = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];
const apocope = (s: string): string => s.replace(/VEINTIUNO$/, 'VEINTIÚN').replace(/(^|\s)UNO$/, '$1UN');
function below1000(n: number): string {
  if (n === 100) return 'CIEN';
  const c = Math.floor(n / 100), r = n % 100, out: string[] = [];
  if (c) out.push(C_WORDS[c]!);
  if (r) out.push(r < 30 ? U_WORDS[r]! : `${D_WORDS[Math.floor(r / 10)]}${r % 10 ? ` Y ${U_WORDS[r % 10]}` : ''}`);
  return out.join(' ');
}
function integerWords(n: number): string {
  if (n === 0) return 'CERO';
  const mill = Math.floor(n / 1_000_000), thou = Math.floor(n / 1000) % 1000, rest = n % 1000, out: string[] = [];
  if (mill) out.push(mill === 1 ? 'UN MILLÓN' : `${apocope(below1000(mill))} MILLONES`);
  if (thou) out.push(thou === 1 ? 'MIL' : `${apocope(below1000(thou))} MIL`);
  if (rest) out.push(below1000(rest));
  return out.join(' ');
}
export function amountInWords(v: string | null | undefined): string {
  const cents = toCents(v || '0'), int = Number(cents / 100n), c = String(cents % 100n).padStart(2, '0');
  const words = apocope(integerWords(int));
  const de = int >= 1_000_000 && int % 1_000_000 === 0 ? ' DE' : '';
  return `${words}${de} ${int === 1 ? 'LEMPIRA' : 'LEMPIRAS'} CON ${c}/100`;
}
