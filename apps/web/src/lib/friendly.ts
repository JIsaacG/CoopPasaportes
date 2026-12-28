import { ApiException } from '../api/client';

/** Errores en lenguaje simple: qué pasó y qué hacer. El código técnico solo va en el detalle plegable. */
export interface Friendly { title: string; message: string; technical: string }

const BY_CODE: Record<string, string> = {
  NETWORK: 'No hay conexión con el sistema. Revise su internet y vuelva a intentar. No se perdió nada de lo que escribió.',
  UNAUTHORIZED: 'Su sesión terminó. Entre otra vez con su usuario y contraseña.',
  UNAUTHENTICATED: 'Su sesión terminó. Entre otra vez con su usuario y contraseña.',
  FORBIDDEN: 'Su usuario no tiene permiso para hacer esto. Pídaselo a la persona que administra el sistema.',
  MUST_CHANGE_PASSWORD: 'Primero debe cambiar su contraseña.',
  INVALID_CREDENTIALS: 'El usuario o la contraseña no son correctos. Revíselos y escríbalos de nuevo.',
  LOGIN_LOCKED: 'Se equivocó varias veces al entrar. Espere unos minutos y vuelva a intentar.',
  RATE_LIMITED: 'Hizo muchas acciones muy rápido. Espere un momento y vuelva a intentar.',
  CONFLICT: 'Otra persona cambió estos datos hace un momento. Recargue la página y vuelva a intentar.',
  REVISION_CONFLICT: 'El sistema estaba ocupado con otro cambio. Vuelva a intentar en un momento.',
  STALE_REVISION: 'Otra persona cambió estos datos hace un momento. Recargue la página y vuelva a intentar.',
  IDEMPOTENCY_CONFLICT: 'Este envío ya se había hecho con otros datos. Empiece de nuevo desde el primer paso.',
  IDEMPOTENCY_KEY_REUSED: 'Este envío ya se había hecho con otros datos. Empiece de nuevo desde el primer paso.',
  VALIDATION_ERROR: 'Hay datos que no son correctos. Revise lo que está marcado en rojo.',
  BAD_JSON: 'No se pudo enviar la información. Recargue la página y vuelva a intentar.',
  NOT_FOUND: 'No se encontró lo que buscaba. Vuelva al inicio y búsquelo otra vez.',
  EXCESS_NOT_ALLOWED: 'El monto es mayor que lo que la persona debe. Baje el monto y vuelva a intentar (al cancelar un préstamo solo se aceptan centavos de más).',
  FUTURE_DATE: 'La fecha no puede ser de un día que todavía no llega. Use la fecha de hoy.',
  RETROACTIVE_DATE: 'Esa fecha es anterior al último cálculo de intereses del préstamo. Use la fecha de hoy.',
  DATE_BEFORE_ACCRUAL: 'Esa fecha es anterior al último cálculo de intereses del préstamo. Use la fecha de hoy.',
  MEMBER_NOT_ACTIVE: 'Esta persona todavía no está activa. Abra su ficha y pulse «Activar afiliado».',
  ACCOUNT_INACTIVE: 'Esa cuenta ya no se usa. Escoja otra.',
  OBLIGATION_NOT_PENDING: 'Esa aportación ya estaba pagada. Vuelva atrás para ver lo que realmente falta.',
  DUPLICATE_CONTRIBUTION: 'La aportación general de ese mes ya está registrada. No se puede registrar dos veces.',
  LOAN_NOT_COLLECTABLE: 'Ese préstamo ya no recibe pagos. Vuelva atrás y quítelo de la lista.',
  LOAN_MEMBER_MISMATCH: 'Ese préstamo no es de esta persona. Vuelva atrás y revise.',
  PROOF_REQUIRED: 'Falta la foto del comprobante. Tome o suba una foto donde se lea el monto.',
  INVALID_IMAGE: 'El archivo no es una foto válida. Use una foto JPG o PNG.',
  PRINCIPAL_OUT_OF_RANGE: 'El monto está fuera de lo que permite este tipo de préstamo. Cambie el monto.',
  INSTALLMENTS_OUT_OF_RANGE: 'Los meses están fuera de lo que permite este tipo de préstamo. Cambie los meses.',
  FEES_EXCEED_PRINCIPAL: 'Los gastos son iguales o mayores que el préstamo. Baje los gastos o suba el monto.',
  INSUFFICIENT_GUARANTEE: 'Esta persona no tiene suficientes aportaciones para respaldar este monto. Pruebe con un monto menor.',
  MAX_LOANS_REACHED: 'Esta persona ya tiene el máximo de préstamos permitidos de este tipo.',
  CAMPAIGN_CLOSED: 'Este préstamo solo se puede pedir durante las fechas de la campaña, y hoy está fuera de ese período.',
  PRODUCT_NOT_ACTIVE: 'Este tipo de préstamo cambió. Vuelva al paso del tipo de préstamo y escoja de nuevo.',
  PRODUCT_RATE_MISSING: 'A este tipo de préstamo todavía le falta la tasa. Configúrela en «Tasas y gastos de préstamos».',
  INSUFFICIENT_FUNDS: 'La cuenta no tiene suficiente dinero para esto. Escoja otra cuenta.',
  ALREADY_DISBURSED: 'El dinero de este préstamo ya se entregó.',
  INVALID_TRANSITION: 'Este préstamo ya cambió de situación. Recargue la página para ver cómo está.',
  INVALID_STATE: 'Esto no se puede hacer con el préstamo en su situación actual.',
  DUPLICATE_MEMBER: 'Ya hay una persona con ese número de identidad. Búsquela en la lista de afiliados.',
  DUPLICATE_RTN: 'Ya hay una persona con ese RTN. Búsquela en la lista de afiliados.',
  DUPLICATE_USER: 'Ya existe un usuario con ese nombre. Escriba otro nombre de usuario.',
  DUPLICATE_ACCOUNT: 'Ya existe una cuenta con ese código. Use otro código.',
  MEMBER_QUOTA_EXCEEDED: 'Ya se llegó al máximo de afiliados activos permitido.',
  MEMBER_INCOMPLETE: 'Faltan datos para activar a esta persona. Complete su ficha y vuelva a intentar.',
  ALREADY_ACTIVE: 'Esta persona ya está activa.',
  DRAFT_EXISTS: 'Ya hay un cambio de tasa o gastos a medias para este tipo de préstamo.',
  PRODUCT_INCOMPLETE: 'Faltan datos para poder usar este cambio. Revise la tasa y los montos.',
  PRODUCT_IMMUTABLE: 'Esta versión ya no se puede cambiar. Prepare un cambio nuevo.',
  WEAK_PASSWORD: 'La contraseña es muy fácil de adivinar. Use al menos 10 letras, números o símbolos.',
  SAME_PASSWORD: 'La contraseña nueva debe ser distinta de la actual.',
  DUAL_APPROVAL_SAME_PERSON: 'Esta aprobación la debe dar otra persona distinta.',
  INTERNAL_ERROR: 'El sistema tuvo un problema. Espere un momento y vuelva a intentar. Si sigue igual, avise a quien administra el sistema.'};

export const friendlyMessage = (code: string): string | undefined => BY_CODE[code];

export function friendlyError(error: unknown): Friendly {
  const e = ApiException.from(error);
  const technical = [`Código: ${e.code}`, e.status ? `Estado HTTP: ${e.status}` : '', `Mensaje: ${e.message}`, e.fields ? `Campos: ${JSON.stringify(e.fields)}` : ''].filter(Boolean).join('\n');
  let message = BY_CODE[e.code];
  if (!message && e.status >= 500) message = BY_CODE.INTERNAL_ERROR;
  if (!message && e.status === 401) message = BY_CODE.UNAUTHORIZED;
  if (!message && e.status === 403) message = BY_CODE.FORBIDDEN;
  message ??= 'No se pudo completar. Revise los datos y vuelva a intentar. Si sigue igual, avise a quien administra el sistema.';
  const title = e.code === 'NETWORK' ? 'No hay conexión' : e.status === 403 || e.code === 'FORBIDDEN' ? 'No tiene permiso' : 'No se pudo completar';
  return { title, message, technical };
}

const FIELD_TEXT: Record<string, string> = {
  principal: 'Revise el monto.', installments: 'Revise los meses.', purpose: 'Cuéntenos para qué es el préstamo.',
  business_date: 'Revise la fecha.', proof_data_url: 'Falta la foto del comprobante.', account_id: 'Escoja una cuenta.',
  member_id: 'Escoja a la persona.', reason: 'Escriba el motivo.', first_names: 'Escriba los nombres.', last_names: 'Escriba los apellidos.',
  doc_number: 'Escriba el número de identidad.', username: 'Revise el nombre de usuario.', password: 'Revise la contraseña.',
  new_password: 'Use una contraseña más segura (al menos 10 caracteres).', current_password: 'La contraseña actual no es correcta.',
  contribution_amount: 'Revise el monto de la aportación.', contribution_day: 'Escriba un día entre 1 y 31.'};
/** Mensaje simple para un campo con error del servidor; null si el servidor no marcó ese campo. */
export function fieldError(error: ApiException | null | undefined, key: string): string | undefined {
  const raw = error?.fields?.[key];
  if (!raw) return undefined;
  if (/^lines\.\d+\./.test(key)) return 'Revise el monto de este renglón.';
  return FIELD_TEXT[key] ?? 'Revise este dato.';
}
