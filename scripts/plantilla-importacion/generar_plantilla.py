"""Genera la plantilla de Excel con la que la gerencia entrega los datos reales de COOMUDH para importarlos.

Uso:
    py -3.12 -I -X utf8 scripts/plantilla-importacion/generar_plantilla.py docs/plantillas/Plantilla_Importacion_COOMUDH.xlsx

La plantilla no lleva datos personales: solo los parámetros vigentes y las cifras de los informes que ya están en
apps/api/src/import/historico.ts. La hoja DICCIONARIO indica el campo del sistema al que va cada columna; si cambia
el modelo de datos, se ajusta aquí y se vuelve a generar.

Diseño de cada hoja de datos: fila 1 título, 2 instrucciones, 3 ayuda por columna, 4 ejemplo (no se importa),
5 encabezados (con filtro), datos desde la fila 6. Las columnas grises se calculan solas y revisan cada fila.
"""
import datetime as dt
import sys

from openpyxl import Workbook
from openpyxl.comments import Comment
from openpyxl.formatting.rule import CellIsRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.workbook.properties import CalcProperties
from openpyxl.worksheet.datavalidation import DataValidation

OUT = sys.argv[1]
HINT, EX, HEAD, FIRST = 3, 4, 5, 6

S00, S01, S02, S03 = "00 Parámetros", "01 Afiliados", "02 Cuenta de ahorro", "03 Préstamos"
S04, S05, S06, S07, S08 = "04 Pagos de préstamos", "05 Caja y bancos", "06 Cierres", "07 Ingresos y gastos", "08 Usuarios"
LAST = {S01: 405, S02: 5005, S03: 805, S04: 6005, S05: 30, S06: 40, S07: 100, S08: 105}

LISTS = {
    "L_TipoAfiliado": ["Socio", "Cliente"],
    "L_TipoDocumento": ["Identidad", "Pasaporte", "Carnet de residente", "Otro"],
    "L_EstadoAfiliado": ["Activo", "Suspendido", "Retirado", "Fallecido"],
    "L_Departamento": ["Atlántida", "Choluteca", "Colón", "Comayagua", "Copán", "Cortés", "El Paraíso", "Francisco Morazán", "Gracias a Dios",
                       "Intibucá", "Islas de la Bahía", "La Paz", "Lempira", "Ocotepeque", "Olancho", "Santa Bárbara", "Valle", "Yoro"],
    "L_TipoMovimiento": ["Aporte", "Retiro", "Dividendo capitalizado", "Ahorro navideño", "Retiro navideño"],
    "L_TipoPrestamo": ["Regular", "SPIN OFF (eventual)", "Ahorro navideño", "Reestructura por mora"],
    "L_EstadoPrestamo": ["Vigente", "Pagado", "Refinanciado", "Reestructurado por mora"],
    "L_TipoCuenta": ["Banco", "Caja"],
    "L_BaseUtilidad": ["Cobrado", "Causado"],
    "L_IngresoGasto": ["Ingreso", "Gasto"],
    "L_Rol": ["Gerente", "Operador", "Consulta", "Administrador técnico", "Socio (portal)"],
    "L_SiNo": ["Sí", "No"],
}
# Equivalencias con los valores internos del sistema (para el importador y el DICCIONARIO).
SYSTEM_VALUES = {
    "L_TipoAfiliado": "SOCIO, CLIENTE",
    "L_TipoDocumento": "DNI, PASAPORTE, CARNET_RESIDENTE, OTRO",
    "L_EstadoAfiliado": "ACTIVO, SUSPENDIDO, RETIRADO, FALLECIDO",
    "L_TipoMovimiento": "APORTE, RETIRO, DIVIDENDO, NAVIDENO, RETIRO_NAVIDENO",
    "L_TipoPrestamo": "NORMAL, RAPIDO, NAVIDENO, MORA",
    "L_EstadoPrestamo": "DESEMBOLSADO; CANCELADO_POR_PAGO (Pagado, Refinanciado, Reestructurado)",
    "L_TipoCuenta": "BANCO, CAJA",
    "L_BaseUtilidad": "COBRADO, CAUSADO",
    "L_Rol": "GERENTE, OPERADOR, CONSULTA, ADMIN_TECNICO, SOCIO",
}

# ───────── Estilo ─────────
FONT = "Arial"
F_BASE = Font(name=FONT, size=10)
F_TITLE = Font(name=FONT, size=14, bold=True, color="1F3864")
F_INTRO = Font(name=FONT, size=9, color="404040")
F_HINT = Font(name=FONT, size=8, italic=True, color="595959")
F_HEAD = Font(name=FONT, size=10, bold=True, color="FFFFFF")
F_EX = Font(name=FONT, size=9, italic=True, color="7F7F7F")
F_CALC = Font(name=FONT, size=10, color="404040")
F_ERR = Font(name=FONT, size=9, color="C00000")
F_WARN = Font(name=FONT, size=9, color="9C5700")
FILL = {k: PatternFill("solid", fgColor=v) for k, v in {
    "R": "1F4E78", "O": "5B9BD5", "C": "7F7F7F", "ex": "EEF1F8", "calc": "F2F2F2", "hint": "FAFAFA", "req": "FFF9E5",
}.items()}
THIN = Side(style="thin", color="BFBFBF")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
FMT = {"date": "DD/MM/YYYY", "money": "#,##0.00", "pct": "0.00%", "int": "0", "text": "@", "num": "General"}
FMT_DESC = {"date": "Fecha dd/mm/aaaa", "money": "Número con 2 decimales (lempiras)", "pct": "Porcentaje mensual (1.25%)",
            "int": "Número entero", "text": "Texto", "num": "Número"}


def serial(d):
    return (d - dt.date(1899, 12, 30)).days


class Col:
    def __init__(self, key, header, kind, fmt, width, hint, desc, field="", lst=None, example=None, formula=None, strict=True):
        self.key, self.header, self.kind, self.fmt, self.width = key, header, kind, fmt, width
        self.hint, self.desc, self.field, self.lst, self.example, self.formula, self.strict = hint, desc, field, lst, example, formula, strict
        self.letter = None


SHEETS = {}  # nombre -> dict(cols, title, intro, ...)
L = {}       # (hoja, clave) -> letra


def rng(sheet, key):
    c = L[(sheet, key)]
    return f"'{sheet}'!${c}${FIRST}:${c}${LAST[sheet]}"


def msg(text):
    return f'"{text}; "'


def checks(items):
    return "&".join(f"IF({c},{m},\"\")" for c, m in items) or '""'


def review_cols(sheet, errs, warns):
    """Estado / Errores / Avisos de cada fila. errs y warns: funciones (r, p, c) -> [(condición, mensaje)]."""
    def blank(r):
        cols = [x for x in SHEETS[sheet]["cols"] if x.kind != "C"]
        return f"COUNTA(${cols[0].letter}{r}:${cols[-1].letter}{r})=0"

    def estado(r, p, c):
        return f'=IF({blank(r)},"",IF({c("errores")}{r}<>"","ERROR",IF({c("avisos")}{r}<>"","AVISO","OK")))'

    return [
        Col("estado", "Estado de la fila", "C", "text", 11, "OK, AVISO o ERROR", "Resultado de la revisión automática. Con ERROR la fila no se puede importar.", formula=estado),
        Col("errores", "Errores (corregir)", "C", "text", 45, "Hay que corregirlos antes de enviar", "Lista de problemas que impiden importar la fila.",
            formula=lambda r, p, c: f"=IF({blank(r)},\"\",{checks(errs(r, p, c))})"),
        Col("avisos", "Avisos (revisar)", "C", "text", 45, "Se puede importar, pero conviene revisarlos", "Cosas raras que conviene confirmar; no impiden importar.",
            formula=lambda r, p, c: f"=IF({blank(r)},\"\",{checks(warns(r, p, c))})"),
    ]


def isdate(x):
    return f"AND({x}<>\"\",NOT(ISNUMBER({x})))"


# ───────── 00 Parámetros ─────────
PARAMS = [  # (nombre definido, parámetro, valor, formato, descripción, campo, obligatorio)
    ("P_Nombre", "Nombre de la cooperativa", "COOMUDH — Cooperativa Mixta de Universitarios para el Desarrollo de Honduras", "text", "Nombre que aparece en recibos e informes.", "settings.name", True),
    ("P_RTN", "RTN de la cooperativa", None, "text", "RTN o número de personería, si existe.", "settings.legal_id", False),
    ("P_FechaCorte", "Fecha de corte de los datos", None, "date", "Último día con movimientos completos en este archivo. Ningún movimiento debe ser posterior.", "cutoff", True),
    ("P_Aporte", "Aportación mensual sugerida (L)", 500, "money", "Monto sugerido por mes (el socio puede aportar más o menos).", "settings.contribution_amount", True),
    ("P_DiaAporte", "Día del mes para aportar", 30, "int", "Día de referencia para la aportación mensual (1 a 31).", "settings.contribution_day", True),
    ("P_MaxNoSocio", "Préstamo máximo para no socios (L)", 50000, "money", "Tope para clientes que no son socios (acta No. 5).", "coop_rules.non_member_max_principal", True),
    ("P_PctAval", "Tope del préstamo de un no socio (% del ahorro del aval)", 0.60, "pct", "El préstamo de un cliente no puede pasar de este % de los ahorros de su socio aval.", "coop_rules.guarantor_savings_pct", True),
    ("P_SoloSocios", "Desde este monto, solo socios (L)", 100000, "money", "Préstamos de este monto o más solo para socios.", "coop_rules.member_only_from", True),
    ("P_Gracia", "Días de gracia para aplicar un pago a su cuota", 10, "int", "Días después del vencimiento en que un pago todavía cuenta para esa cuota.", "coop_rules.payment_grace_days", True),
    ("P_TasaDividendo", "Tasa mensual para calcular dividendos", 0.0125, "pct", "Cada aporte gana (tasa ÷ 30) por día hasta el cierre.", "coop_rules.dividend_monthly_rate", True),
    ("P_Base", "Base de la utilidad", "Cobrado", "text", "Cobrado = interés recibido en efectivo (informe 2025-2026). Causado = interés de la tabla (informes 2022-2025).", "coop_rules.income_basis", True),
    ("P_TasaRegular", "Tasa mensual — Préstamo regular", 0.0125, "pct", "Interés mensual sobre el saldo.", "products.NORMAL.annual_nominal_rate (×12)", True),
    ("P_TasaSpin", "Tasa mensual — SPIN OFF (eventual)", 0.05, "pct", "5 % del monto, pagadero en el mes.", "products.RAPIDO.annual_nominal_rate (×12)", True),
    ("P_TasaNavideno", "Tasa mensual — Préstamo con ahorro navideño", 0.025, "pct", "Interés mensual sobre el saldo.", "products.NAVIDENO.annual_nominal_rate (×12)", True),
    ("P_TasaMora", "Tasa mensual — Reestructura por mora", 0.025, "pct", "El saldo en mora se rehace a 12 meses a esta tasa.", "products.MORA.annual_nominal_rate (×12)", True),
    ("P_MaxRegular", "Monto máximo — Préstamo regular (L)", 500000, "money", "", "products.NORMAL.maximum_principal", False),
    ("P_MaxSpin", "Monto máximo — SPIN OFF (L)", 5000, "money", "Tope desde el acta No. 4.", "products.RAPIDO.maximum_principal", False),
    ("P_MaxNavideno", "Monto máximo — Préstamo con ahorro navideño (L)", 50000, "money", "", "products.NAVIDENO.maximum_principal", False),
    ("P_MaxMora", "Monto máximo — Reestructura por mora (L)", 500000, "money", "", "products.MORA.maximum_principal", False),
    ("P_PlazoRegular", "Plazo máximo — Préstamo regular (meses)", 84, "int", "", "products.NORMAL.maximum_installments", False),
    ("P_PlazoSpin", "Plazo máximo — SPIN OFF (meses)", 1, "int", "", "products.RAPIDO.maximum_installments", False),
    ("P_PlazoNavideno", "Plazo máximo — Préstamo con ahorro navideño (meses)", 24, "int", "", "products.NAVIDENO.maximum_installments", False),
    ("P_PlazoMora", "Plazo máximo — Reestructura por mora (meses)", 24, "int", "", "products.MORA.maximum_installments", False),
    ("P_FondoRegular", "Fondo disponible para préstamos regulares (L) — opcional", None, "money", "Si se llena, el sistema no deja entregar más de lo que hay en el fondo.", "funds.NORMAL.balance", False),
    ("P_FondoSpin", "Fondo disponible para SPIN OFF (L) — opcional", None, "money", "Caja aparte de los préstamos eventuales.", "funds.RAPIDO.balance", False),
    ("P_FondoNavideno", "Fondo disponible para préstamos con ahorro navideño (L) — opcional", None, "money", "", "funds.NAVIDENO.balance", False),
]
PARAM_ROW = {name: FIRST + i for i, (name, *_rest) in enumerate(PARAMS)}
P = {name: f"'{S00}'!$B${row}" for name, row in PARAM_ROW.items()}

# ───────── 01 Afiliados ─────────
def a_errs(r, p, c):
    A, B, E, F, G = (f"${c(k)}{r}" for k in ("code", "kind", "doc_type", "doc_number", "rtn"))
    return [
        (f'{A}=""', msg("Falta el código")),
        (f'AND({A}<>"",COUNTIF({rng(S01, "code")},{A})>1)', msg("Código repetido")),
        (f'AND({A}<>"",{B}="Socio",LEFT({A},2)<>"S-")', msg("El código de un socio empieza con S- (ej. S-0001)")),
        (f'AND({A}<>"",{B}="Cliente",LEFT({A},2)<>"C-")', msg("El código de un cliente empieza con C- (ej. C-0001)")),
        (f'{B}=""', msg("Falta el tipo (Socio o Cliente)")),
        (f'${c("first_names")}{r}=""', msg("Faltan los nombres")),
        (f'${c("last_names")}{r}=""', msg("Faltan los apellidos")),
        (f'{E}=""', msg("Falta el tipo de documento")),
        (f'{F}=""', msg("Falta el número de documento")),
        (f'AND({F}<>"",COUNTIF({rng(S01, "doc_number")},{F})>1)', msg("Número de documento repetido")),
        (f'AND({E}="Identidad",{F}<>"",LEN(SUBSTITUTE({F},"-",""))<>13)', msg("La identidad debe tener 13 dígitos (0801-1990-12345)")),
        (f'AND({G}<>"",LEN(SUBSTITUTE({G},"-",""))<>14)', msg("El RTN debe tener 14 dígitos")),
        (f'AND({G}<>"",COUNTIF({rng(S01, "rtn")},{G})>1)', msg("RTN repetido")),
        (isdate(f"${c('birth_date')}{r}"), msg("La fecha de nacimiento no es válida")),
        (f'AND(${c("declared_income")}{r}<>"",NOT(ISNUMBER(${c("declared_income")}{r})))', msg("El ingreso mensual debe ser un número")),
        (f'AND(${c("email")}{r}<>"",ISERROR(FIND("@",${c("email")}{r})))', msg("El correo no es válido")),
        (f'${c("join_date")}{r}=""', msg("Falta la fecha de ingreso")),
        (isdate(f"${c('join_date')}{r}"), msg("La fecha de ingreso no es válida")),
        (f'${c("status")}{r}=""', msg("Falta el estado")),
        (f'AND(ISNUMBER(${c("bal_aportes")}{r}),${c("bal_aportes")}{r}<-0.005)', msg("El saldo de aportaciones queda negativo (revise la hoja 02)")),
    ]


def a_warns(r, p, c):
    A, B, X = f"${c('code')}{r}", f"${c('kind')}{r}", f"${c('status')}{r}"
    bal = f"${c('bal_aportes')}{r}"
    return [
        (f'AND({B}="Socio",OR(${c("rtn")}{r}="",${c("address")}{r}="",${c("phone")}{r}="",${c("email")}{r}=""))',
         msg("Faltan RTN, dirección, teléfono o correo: se importa, pero hay que completarlos para activar el portal")),
        (f'AND(OR({X}="Retirado",{X}="Fallecido"),${c("status_reason")}{r}="")', msg("Escriba el motivo y la fecha del retiro")),
        (f'AND({X}="Retirado",ISNUMBER({bal}),{bal}>1)', msg("Está retirado pero tiene saldo de aportaciones")),
        (f'AND({X}="Activo",{B}="Socio",ISNUMBER({bal}),{bal}<=0)', msg("Socio activo sin aportaciones en la hoja 02")),
        (f'AND({B}="Cliente",{A}<>"",COUNTIF({rng(S03, "borrower")},{A})=0)', msg("Cliente sin préstamos en la hoja 03")),
        (f'AND(ISNUMBER(${c("join_date")}{r}),{P["P_FechaCorte"]}<>"",${c("join_date")}{r}>{P["P_FechaCorte"]})', msg("Ingreso posterior a la fecha de corte")),
    ]


def sav_sum(r, c, kinds_pos, kinds_neg):
    terms = [f'SUMIFS({rng(S02, "amount")},{rng(S02, "code")},${c("code")}{r},{rng(S02, "kind")},"{k}")' for k in kinds_pos]
    terms += [f'-SUMIFS({rng(S02, "amount")},{rng(S02, "code")},${c("code")}{r},{rng(S02, "kind")},"{k}")' for k in kinds_neg]
    return f'=IF(${c("code")}{r}="","",{"+".join(terms).replace("+-", "-")})'


SHEETS[S01] = dict(
    title="01 · Afiliados (socios y clientes)",
    intro="Una fila por persona: socios (aportan y reciben dividendos) y clientes (no socios con préstamo). Llene primero esta hoja: las demás usan el código. "
          "La fila 4 es un ejemplo y no se importa; escriba desde la fila 6.",
    cols=[
        Col("code", "Código *", "R", "text", 11, "S-0001 socios · C-0001 clientes", "Código único del afiliado. Socios S-0001, S-0002…; clientes C-0001… Se usa en todas las demás hojas.", "member.code", example="S-0000"),
        Col("kind", "Tipo *", "R", "text", 10, "Lista", "Socio: aporta y recibe dividendos. Cliente: solo tiene préstamos y necesita socio aval.", "member.kind", "L_TipoAfiliado", "Socio"),
        Col("first_names", "Nombres *", "R", "text", 18, "Como en la identidad", "Nombres completos.", "member.first_names", example="María José"),
        Col("last_names", "Apellidos *", "R", "text", 18, "Como en la identidad", "Apellidos completos.", "member.last_names", example="Pérez López"),
        Col("doc_type", "Tipo de documento *", "R", "text", 14, "Lista", "Documento de identificación.", "member.doc_type", "L_TipoDocumento", "Identidad"),
        Col("doc_number", "Número de documento *", "R", "text", 17, "0801-1990-12345", "Número de identidad (13 dígitos, con o sin guiones) o del pasaporte. No se puede repetir.", "member.doc_number", example="0801-1985-01234"),
        Col("rtn", "RTN", "O", "text", 17, "14 dígitos", "RTN numérico. Necesario para activar al socio.", "member.rtn", example="08011985012345"),
        Col("birth_date", "Fecha de nacimiento", "O", "date", 12, "dd/mm/aaaa", "Fecha de nacimiento.", "member.birth_date", example=dt.date(1985, 3, 14)),
        Col("nationality", "Nacionalidad", "O", "text", 12, "Hondureña", "Si se deja vacío: Hondureña.", "member.nationality", example="Hondureña"),
        Col("occupation", "Profesión u ocupación", "O", "text", 18, "", "Profesión u ocupación.", "member.occupation", example="Docente universitaria"),
        Col("workplace", "Lugar de trabajo", "O", "text", 16, "", "Institución o empresa donde trabaja.", "member.workplace", example="UNAH"),
        Col("declared_income", "Ingreso mensual (L)", "O", "money", 12, "Número", "Ingreso mensual declarado.", "member.declared_income", example=25000),
        Col("address", "Dirección", "O", "text", 26, "Colonia, calle, casa", "Dirección de domicilio. Necesaria para activar al socio.", "member.address", example="Col. Kennedy, bloque 3, casa 12"),
        Col("department", "Departamento", "O", "text", 15, "Lista", "Departamento de Honduras.", "member.department", "L_Departamento", "Francisco Morazán"),
        Col("municipality", "Municipio", "O", "text", 14, "", "Municipio.", "member.municipality", example="Distrito Central"),
        Col("phone", "Teléfono", "O", "text", 11, "9999-9999", "Celular principal. Necesario para activar al socio.", "member.phone", example="9999-0000"),
        Col("phone_alt", "Teléfono alterno", "O", "text", 11, "", "Otro teléfono.", "member.phone_alt"),
        Col("email", "Correo", "O", "text", 22, "nombre@dominio", "Correo electrónico. Necesario para activar al socio.", "member.email", example="maria.perez@ejemplo.hn"),
        Col("reference_name", "Referencia: nombre", "O", "text", 18, "", "Persona de referencia o contacto de emergencia.", "member.reference_name", example="José Pérez"),
        Col("reference_phone", "Referencia: teléfono", "O", "text", 11, "", "Teléfono de la referencia.", "member.reference_phone", example="9888-0000"),
        Col("reference_relation", "Referencia: parentesco", "O", "text", 12, "", "Parentesco o relación.", "member.reference_relation", example="Hermano"),
        Col("join_date", "Fecha de ingreso *", "R", "date", 12, "dd/mm/aaaa", "Fecha en que entró como socio (o del primer préstamo, si es cliente).", "member.join_date", example=dt.date(2022, 2, 13)),
        Col("resolution_ref", "Acta o resolución de ingreso", "O", "text", 14, "Acta No. 3", "Acta de la asamblea o resolución que lo aprobó.", "member.resolution_ref", example="Acta No. 3"),
        Col("status", "Estado *", "R", "text", 11, "Lista", "Situación actual del afiliado.", "member.status", "L_EstadoAfiliado", "Activo"),
        Col("status_reason", "Motivo del estado", "O", "text", 22, "Si está retirado: fecha y motivo", "Motivo del retiro, suspensión o fallecimiento, con la fecha.", "member.status_reason"),
        Col("notes", "Notas", "O", "text", 24, "", "Observaciones (por ejemplo, el número de socio en el registro de la directiva).", "member.notes", example="Socio No. 1 del registro de cuenta"),
        Col("bal_aportes", "Saldo de aportaciones (hoja 02)", "C", "money", 14, "Aportes + dividendos − retiros", "Suma de sus movimientos en la hoja 02. Compárelo con el registro de cuenta.",
            formula=lambda r, p, c: sav_sum(r, c, ["Aporte", "Dividendo capitalizado"], ["Retiro"])),
        Col("bal_navideno", "Saldo ahorro navideño (hoja 02)", "C", "money", 14, "Navideño − retiros navideños", "Saldo del ahorro navideño según la hoja 02.",
            formula=lambda r, p, c: sav_sum(r, c, ["Ahorro navideño"], ["Retiro navideño"])),
        Col("loans_active", "Préstamos vigentes (hoja 03)", "C", "int", 11, "", "Cantidad de préstamos vigentes en la hoja 03.",
            formula=lambda r, p, c: f'=IF(${c("code")}{r}="","",COUNTIFS({rng(S03, "borrower")},${c("code")}{r},{rng(S03, "status")},"Vigente"))'),
    ],
    errs=a_errs, warns=a_warns,
)

# ───────── 02 Cuenta de ahorro ─────────
def member_lookup(sheet_key_expr, key):
    return f"INDEX({rng(S01, key)},MATCH({sheet_key_expr},{rng(S01, 'code')},0))"


def s_errs(r, p, c):
    A, B, C, D, E = (f"${c(k)}{r}" for k in ("code", "date", "kind", "amount", "closing"))
    return [
        (f'{A}=""', msg("Falta el código del afiliado")),
        (f'AND({A}<>"",ISNA(MATCH({A},{rng(S01, "code")},0)))', msg("El código no existe en 01 Afiliados")),
        (f'AND({A}<>"",IFERROR({member_lookup(A, "kind")}="Cliente",FALSE))', msg("Es un cliente: los clientes no tienen cuenta de ahorro")),
        (f'{B}=""', msg("Falta la fecha")),
        (isdate(B), msg("La fecha no es válida")),
        (f'AND(ISNUMBER({B}),{A}=${c("code")}{p},ISNUMBER(${c("date")}{p}),{B}<${c("date")}{p})', msg("Fuera de orden: ordene por código y luego por fecha")),
        (f'{C}=""', msg("Falta el tipo de movimiento")),
        (f'NOT(ISNUMBER({D}))', msg("Falta el monto o no es un número")),
        (f'AND(ISNUMBER({D}),{D}<=0)', msg("El monto debe ser mayor que cero (los retiros también se escriben en positivo)")),
        (f'AND({E}<>"",ISNA(MATCH({E},{rng(S06, "id")},0)))', msg("El cierre no existe en 06 Cierres")),
        (f'AND({E}<>"",{C}<>"Dividendo capitalizado")', msg("Solo los dividendos llevan cierre")),
        (f'AND(ISNUMBER(${c("run_aportes")}{r}),${c("run_aportes")}{r}<-0.005)', msg("El saldo de aportaciones queda negativo")),
        (f'AND(ISNUMBER(${c("run_navideno")}{r}),${c("run_navideno")}{r}<-0.005)', msg("El saldo navideño queda negativo")),
    ]


def s_warns(r, p, c):
    A, B, C, E, H = (f"${c(k)}{r}" for k in ("code", "date", "kind", "closing", "book_balance"))
    run = f'IF(OR({C}="Ahorro navideño",{C}="Retiro navideño"),${c("run_navideno")}{r},${c("run_aportes")}{r})'
    return [
        (f'AND({C}="Dividendo capitalizado",{E}="",ISNA(MATCH({B},{rng(S06, "end")},0)))', msg("Dividendo sin cierre: indique a qué cierre de la hoja 06 corresponde")),
        (f'AND(ISNUMBER({H}),ABS({H}-N({run}))>0.05)', f'"No cuadra con su registro: usted tiene "&TEXT({H},"#,##0.00")&" y la suma da "&TEXT(N({run}),"#,##0.00")&"; "'),
        (f'AND(ISNUMBER({B}),{P["P_FechaCorte"]}<>"",{B}>{P["P_FechaCorte"]})', msg("Fecha posterior a la fecha de corte")),
        (f'AND(ISNUMBER({B}),IFERROR({B}<{member_lookup(A, "join_date")},FALSE))', msg("Movimiento anterior a la fecha de ingreso del socio")),
    ]


def running(r, p, c, pos, neg):
    A, C, D = f"${c('code')}{r}", f"${c('kind')}{r}", f"${c('amount')}{r}"
    me = c("run_aportes") if "Aporte" in pos else c("run_navideno")
    cond_pos = "OR(" + ",".join(f'{C}="{k}"' for k in pos) + ")"
    cond_neg = "OR(" + ",".join(f'{C}="{k}"' for k in neg) + ")"
    return f'=IF({A}="","",IF({A}=${c("code")}{p},N(${me}{p}),0)+IF(ISNUMBER({D}),IF({cond_pos},{D},IF({cond_neg},-{D},0)),0))'


SHEETS[S02] = dict(
    title="02 · Cuenta de ahorro (registro de cuenta y ahorro navideño)",
    intro="Una fila por movimiento: aportes, retiros, dividendos capitalizados, ahorro navideño y sus retiros. Ordene por código y luego por fecha. "
          "Montos siempre positivos (el tipo dice si suma o resta). Si anota el saldo de su registro, la hoja lo compara con la suma.",
    cols=[
        Col("code", "Código del afiliado *", "R", "text", 12, "Igual que en 01", "Código del socio (hoja 01).", "savings.member_id (por código)", "L_Codigos", "S-0000", strict=False),
        Col("date", "Fecha *", "R", "date", 12, "dd/mm/aaaa", "Fecha del depósito, retiro o capitalización.", "savings_move.date", example=dt.date(2025, 5, 30)),
        Col("kind", "Tipo de movimiento *", "R", "text", 20, "Lista", "Aporte y dividendo suman a las aportaciones; retiro resta. Ahorro navideño y retiro navideño van en su propia cuenta.", "savings_move.kind", "L_TipoMovimiento", "Aporte"),
        Col("amount", "Monto (L) *", "R", "money", 12, "Siempre positivo", "Monto del movimiento, sin signo.", "savings_move.amount", example=500),
        Col("closing", "Cierre (solo dividendos)", "O", "text", 12, "Id de la hoja 06", "A qué cierre corresponde el dividendo. Si se deja vacío, se usa el cierre cuya fecha de fin sea la fecha del movimiento.", "savings_move.closing_id", "L_Cierres"),
        Col("ref", "Recibo o referencia", "O", "text", 14, "No. de recibo, depósito", "Número de recibo, boleta o transferencia.", "savings_move.ref", example="Recibo 0123"),
        Col("note", "Nota", "O", "text", 22, "", "Observación.", "savings_move.note", example="Aporte de mayo"),
        Col("book_balance", "Saldo según su registro (opcional)", "O", "money", 14, "Para comparar", "Saldo que muestra el registro de cuenta de la directiva después de este movimiento. Solo sirve para comparar; no se importa.", "(solo control)", example=12500),
        Col("name", "Nombre (de la hoja 01)", "C", "text", 24, "", "Nombre del afiliado según la hoja 01.",
            formula=lambda r, p, c: f'=IF(${c("code")}{r}="","",IFERROR({member_lookup("$" + c("code") + str(r), "first_names")}&" "&{member_lookup("$" + c("code") + str(r), "last_names")},"¿?"))'),
        Col("run_aportes", "Saldo de aportaciones", "C", "money", 14, "Saldo corrido", "Saldo corrido de aportaciones del afiliado hasta esta fila.",
            formula=lambda r, p, c: running(r, p, c, ["Aporte", "Dividendo capitalizado"], ["Retiro"])),
        Col("run_navideno", "Saldo navideño", "C", "money", 13, "Saldo corrido", "Saldo corrido del ahorro navideño hasta esta fila.",
            formula=lambda r, p, c: running(r, p, c, ["Ahorro navideño"], ["Retiro navideño"])),
    ],
    errs=s_errs, warns=s_warns,
)

# ───────── 03 Préstamos ─────────
def loan_lookup(expr, key):
    return f"INDEX({rng(S03, key)},MATCH({expr},{rng(S03, 'number')},0))"


def l_errs(r, p, c):
    A, B, D, E, F, H, I, K, Lc, M, N = (f"${c(k)}{r}" for k in ("number", "borrower", "principal", "rate", "term", "disbursed", "first_due", "guarantor", "status", "closed_at", "refinanced_by"))
    return [
        (f'{A}=""', msg("Falta el número de préstamo")),
        (f'AND({A}<>"",COUNTIF({rng(S03, "number")},{A})>1)', msg("Número de préstamo repetido")),
        (f'{B}=""', msg("Falta el código del deudor")),
        (f'AND({B}<>"",ISNA(MATCH({B},{rng(S01, "code")},0)))', msg("El deudor no existe en 01 Afiliados")),
        (f'${c("product")}{r}=""', msg("Falta el tipo de préstamo")),
        (f'OR(NOT(ISNUMBER({D})),N({D})<=0)', msg("Falta el monto o no es válido")),
        (f'NOT(ISNUMBER({E}))', msg("Falta la tasa mensual")),
        (f'AND(ISNUMBER({E}),{E}>0.2)', msg("Tasa muy alta: escríbala como porcentaje mensual (1.25%)")),
        (f'OR(NOT(ISNUMBER({F})),N({F})<1,N({F})<>INT(N({F})))', msg("El plazo debe ser un número entero de meses")),
        (f'NOT(ISNUMBER({H}))', msg("Falta la fecha de desembolso o no es válida")),
        (f'NOT(ISNUMBER({I}))', msg("Falta la fecha de la primera cuota o no es válida")),
        (f'AND(ISNUMBER({H}),ISNUMBER({I}),{I}<={H})', msg("La primera cuota debe ser después del desembolso")),
        (f'AND({K}<>"",ISNA(MATCH({K},{rng(S01, "code")},0)))', msg("El socio aval no existe en 01 Afiliados")),
        (f'AND({K}<>"",IFERROR({member_lookup(K, "kind")}<>"Socio",FALSE))', msg("El aval debe ser un socio")),
        (f'{Lc}=""', msg("Falta el estado")),
        (f'AND(OR({Lc}="Refinanciado",{Lc}="Reestructurado por mora"),{N}="")', msg("Indique el número del préstamo con que se canceló")),
        (f'AND({N}<>"",ISNA(MATCH({N},{rng(S03, "number")},0)))', msg("El préstamo nuevo no existe en esta hoja")),
        (f'AND({N}<>"",{N}={A})', msg("Un préstamo no puede cancelarse consigo mismo")),
        (isdate(M), msg("La fecha de cancelación no es válida")),
        (f'AND(ISNUMBER(${c("balance")}{r}),${c("balance")}{r}<-0.05)', msg("El saldo queda negativo: revise los pagos en la hoja 04")),
    ]


def l_warns(r, p, c):
    B, C, D, E, F, G, H, K, Lc, M = (f"${c(k)}{r}" for k in ("borrower", "product", "principal", "rate", "term", "agreed_payment", "disbursed", "guarantor", "status", "closed_at"))
    V, S, R = f"${c('balance')}{r}", f"${c('payments')}{r}", f"${c('calc_payment')}{r}"
    is_client = f'IFERROR({member_lookup(B, "kind")}="Cliente",FALSE)'
    rate_of = (f'IF({C}="Regular",{P["P_TasaRegular"]},IF({C}="SPIN OFF (eventual)",{P["P_TasaSpin"]},'
               f'IF({C}="Ahorro navideño",{P["P_TasaNavideno"]},IF({C}="Reestructura por mora",{P["P_TasaMora"]},{E}))))')
    return [
        (f'AND({Lc}="Vigente",ISNUMBER({V}),{V}<=0.05,N({S})>0)', msg("Saldo en cero: ¿ya está pagado?")),
        (f'AND({Lc}="Pagado",ISNUMBER({V}),{V}>0.05)', f'"Marcado como pagado pero queda saldo de "&TEXT({V},"#,##0.00")&"; "'),
        (f'AND({Lc}<>"Vigente",{Lc}<>"",{M}="")', msg("Falta la fecha de cancelación")),
        (f'AND({Lc}="Vigente",N({S})=0)', msg("Sin pagos registrados en la hoja 04")),
        (f'AND({is_client},{K}="")', msg("Cliente sin socio aval")),
        (f'AND({is_client},ISNUMBER({D}),{D}>{P["P_MaxNoSocio"]})', msg("Pasa del máximo para no socios")),
        (f'AND(ISNUMBER({G}),ISNUMBER({R}),ABS({G}-N({R}))>1)', f'"La cuota pactada difiere de la calculada ("&TEXT(N({R}),"#,##0.00")&"); "'),
        (f'AND({C}="SPIN OFF (eventual)",ISNUMBER({F}),{F}<>1)', msg("El SPIN OFF normalmente es a 1 mes")),
        (f'AND(ISNUMBER({E}),ISNUMBER({rate_of}),ABS({E}-{rate_of})>0.00001)', msg("Tasa distinta de la del tipo de préstamo (hoja 00)")),
        (f'AND(ISNUMBER({H}),{P["P_FechaCorte"]}<>"",{H}>{P["P_FechaCorte"]})', msg("Desembolso posterior a la fecha de corte")),
    ]


S04_N = lambda key: rng(S04, key)  # noqa: E731

SHEETS[S03] = dict(
    title="03 · Préstamos (datos del pagaré)",
    intro="Una fila por préstamo, incluidos los ya pagados, los SPIN OFF y los refinanciados. Los pagos mes a mes van en la hoja 04. "
          "Si un préstamo se canceló con otro (refinanciamiento o mora), márquelo así e indique el préstamo nuevo: no registre el traslado del saldo como pago.",
    cols=[
        Col("number", "No. de préstamo *", "R", "text", 12, "P-0001 o el suyo", "Identificador único que usted elige (por ejemplo P-0001, o el número del pagaré). Se usa en la hoja 04.", "loan.import_meta / loan.number", example="P-0000"),
        Col("borrower", "Código del deudor *", "R", "text", 11, "De la hoja 01", "Código del socio o cliente que recibió el préstamo.", "loan.member_id (por código)", "L_Codigos", "S-0000", strict=False),
        Col("product", "Tipo de préstamo *", "R", "text", 18, "Lista", "Regular, SPIN OFF, con ahorro navideño o reestructura por mora.", "loan.product_code", "L_TipoPrestamo", "Regular"),
        Col("principal", "Monto entregado (L) *", "R", "money", 13, "Incluye costo de transferencia", "Monto del pagaré (si el costo de la transferencia se sumó al monto, inclúyalo).", "loan.principal", example=50000),
        Col("rate", "Tasa mensual *", "R", "pct", 9, "1.25%", "Interés mensual sobre el saldo (1.25 % regular, 5 % SPIN OFF, 2.5 % mora).", "loan.contract.rate (×12)", example=0.0125),
        Col("term", "Plazo (meses) *", "R", "int", 9, "Número de cuotas", "Número de cuotas mensuales del pagaré.", "loan.installments", example=24),
        Col("agreed_payment", "Cuota pactada (L)", "O", "money", 12, "Del pagaré", "Cuota nivelada escrita en el pagaré, para comparar con la calculada.", "(solo control)"),
        Col("disbursed", "Fecha de desembolso *", "R", "date", 12, "dd/mm/aaaa", "Fecha en que se entregó el dinero.", "loan.disbursement_date", example=dt.date(2025, 6, 15)),
        Col("first_due", "Fecha de la primera cuota *", "R", "date", 12, "dd/mm/aaaa", "Vencimiento de la cuota 1. Las demás vencen el mismo día de cada mes.", "loan.request.first_due_date", example=dt.date(2025, 7, 15)),
        Col("purpose", "Destino del préstamo", "O", "text", 18, "", "Para qué se usó (vivienda, estudios, consolidación…).", "loan.purpose", example="Mejoras de vivienda"),
        Col("guarantor", "Código del socio aval", "O", "text", 11, "Solo clientes", "Socio que respalda a un cliente (no socio).", "loan.guarantor_member_id", "L_Codigos", strict=False),
        Col("status", "Estado *", "R", "text", 14, "Lista", "Vigente: todavía se debe. Pagado: se terminó de pagar. Refinanciado / Reestructurado: se canceló con otro préstamo.", "loan.status / loan.closed_reason", "L_EstadoPrestamo", "Vigente"),
        Col("closed_at", "Fecha de cancelación", "O", "date", 12, "Si no está vigente", "Fecha del último pago o del refinanciamiento.", "loan.closed_at"),
        Col("refinanced_by", "Cancelado con el préstamo No.", "O", "text", 12, "Refinanciado o mora", "Número (de esta hoja) del préstamo nuevo que lo canceló.", "loan.refinanced_by", "L_Prestamos"),
        Col("ref", "Pagaré o referencia", "O", "text", 12, "", "Número de pagaré, letra de cambio o acta de aprobación.", "loan.import_meta", example="Pagaré No. 45"),
        Col("notes", "Notas", "O", "text", 22, "", "Observaciones.", "loan.import_meta.decisions"),
        Col("borrower_name", "Deudor (de la hoja 01)", "C", "text", 24, "", "Nombre del deudor según la hoja 01.",
            formula=lambda r, p, c: f'=IF(${c("borrower")}{r}="","",IFERROR({member_lookup("$" + c("borrower") + str(r), "first_names")}&" "&{member_lookup("$" + c("borrower") + str(r), "last_names")},"¿?"))'),
        Col("calc_payment", "Cuota calculada (L)", "C", "money", 12, "Cuota nivelada", "Cuota nivelada según monto, tasa y plazo.",
            formula=lambda r, p, c: (f'=IF(AND(ISNUMBER(${c("principal")}{r}),ISNUMBER(${c("rate")}{r}),ISNUMBER(${c("term")}{r}),N(${c("term")}{r})>0),'
                                     f'IF(${c("rate")}{r}=0,ROUND(${c("principal")}{r}/${c("term")}{r},2),'
                                     f'ROUND(${c("principal")}{r}*${c("rate")}{r}/(1-(1+${c("rate")}{r})^(-${c("term")}{r})),2)),"")')),
        Col("payments", "Meses registrados (hoja 04)", "C", "int", 10, "", "Filas de este préstamo en la hoja 04.",
            formula=lambda r, p, c: f'=IF(${c("number")}{r}="","",COUNTIF({S04_N("loan")},${c("number")}{r}))'),
        Col("total_paid", "Total pagado (L)", "C", "money", 12, "", "Suma de los pagos de la hoja 04.",
            formula=lambda r, p, c: f'=IF(${c("number")}{r}="","",SUMIFS({S04_N("paid")},{S04_N("loan")},${c("number")}{r}))'),
        Col("total_interest", "Intereses (L)", "C", "money", 12, "", "Suma de los intereses aplicados en la hoja 04.",
            formula=lambda r, p, c: f'=IF(${c("number")}{r}="","",SUMIFS({S04_N("interest_used")},{S04_N("loan")},${c("number")}{r}))'),
        Col("balance", "Saldo actual (L)", "C", "money", 12, "Última fila de la hoja 04", "Saldo final de la última cuota registrada (o el monto, si no tiene pagos).",
            formula=lambda r, p, c: (f'=IF(${c("number")}{r}="","",IF(N(${c("payments")}{r})=0,N(${c("principal")}{r}),'
                                     f'IFERROR(LOOKUP(2,1/({S04_N("loan")}=${c("number")}{r}),{S04_N("closing")}),"")))')),
    ],
    errs=l_errs, warns=l_warns,
)

# ───────── 04 Pagos de préstamos ─────────
def p_errs(r, p, c):
    A, B, C, D, E = (f"${c(k)}{r}" for k in ("loan", "n", "due", "paid_date", "paid"))
    disb = loan_lookup(A, "disbursed")
    return [
        (f'{A}=""', msg("Falta el número de préstamo")),
        (f'AND({A}<>"",ISNA(MATCH({A},{rng(S03, "number")},0)))', msg("El préstamo no existe en 03 Préstamos")),
        (f'NOT(ISNUMBER({B}))', msg("Falta el número de cuota")),
        (f'AND(ISNUMBER({B}),{A}=${c("loan")}{p},ISNUMBER(${c("n")}{p}),{B}<>N(${c("n")}{p})+1)', msg("Cuotas fuera de orden o falta una: ordene por préstamo y cuota (1, 2, 3…)")),
        (f'AND(ISNUMBER({B}),{A}<>${c("loan")}{p},{B}<>1)', msg("La primera fila de cada préstamo es la cuota 1 (¿filas del préstamo separadas?)")),
        (isdate(C), msg("La fecha de vencimiento no es válida")),
        (isdate(D), msg("La fecha de pago no es válida")),
        (f'AND({E}<>"",NOT(ISNUMBER({E})))', msg("El monto pagado debe ser un número")),
        (f'AND(ISNUMBER({E}),N({E})<0)', msg("El monto pagado no puede ser negativo")),
        (f'AND(N({E})>0,{D}="")', msg("Falta la fecha de pago")),
        (f'AND({D}<>"",N({E})=0)', msg("Hay fecha de pago pero no monto")),
        (f'AND(ISNUMBER({D}),IFERROR({D}<{disb},FALSE))', msg("Pago anterior al desembolso")),
        (f'AND(ISNUMBER(${c("closing")}{r}),${c("closing")}{r}<-0.05)', msg("El saldo queda negativo")),
    ]


def p_warns(r, p, c):
    A, D, F, G = (f"${c(k)}{r}" for k in ("loan", "paid_date", "interest", "book_balance"))
    K, Lc, E = f"${c('opening')}{r}", f"${c('interest_used')}{r}", f"${c('paid')}{r}"
    rate = f"IFERROR({loan_lookup(A, 'rate')},0)"
    calc = f"ROUND(N({K})+N({Lc})-N({E}),2)"
    return [
        (f'AND(ISNUMBER({G}),ABS({G}-{calc})>0.05)', f'"Su libro dice "&TEXT({G},"#,##0.00")&" y el cálculo da "&TEXT({calc},"#,##0.00")&": se respeta su libro; "'),
        (f'AND(ISNUMBER({F}),ABS({F}-ROUND(N({K})*{rate},2))>0.05)', f'"El interés escrito difiere del calculado ("&TEXT(ROUND(N({K})*{rate},2),"#,##0.00")&"); "'),
        (f'AND({A}=${c("loan")}{p},ISNUMBER(${c("closing")}{p}),${c("closing")}{p}<=0.05)', msg("El préstamo ya estaba en cero en la fila anterior")),
        (f'AND(ISNUMBER({D}),{P["P_FechaCorte"]}<>"",{D}>{P["P_FechaCorte"]})', msg("Pago posterior a la fecha de corte")),
    ]


SHEETS[S04] = dict(
    title="04 · Pagos de préstamos (tabla real, mes por mes)",
    intro="Una fila por mes de cada préstamo, como en el libro de amortizaciones: cuota 1, 2, 3… aunque ese mes no haya pagado (deje el pago vacío y el interés se suma al saldo). "
          "Ordene por préstamo y cuota. Si en un mes hubo dos pagos, súmelos y anote las fechas en la nota. El interés y el saldo son opcionales: si los deja vacíos se calculan.",
    cols=[
        Col("loan", "No. de préstamo *", "R", "text", 12, "De la hoja 03", "Número del préstamo (hoja 03).", "loan.ledger (por número)", "L_Prestamos", "P-0000", strict=False),
        Col("n", "Cuota No. *", "R", "int", 8, "1, 2, 3…", "Número de la cuota o del mes.", "ledger.n", example=1),
        Col("due", "Fecha de vencimiento", "O", "date", 12, "dd/mm/aaaa", "Vencimiento de la cuota. Si se deja vacía, se calcula desde la primera cuota.", "ledger.due_date", example=dt.date(2025, 7, 15)),
        Col("paid_date", "Fecha de pago", "O", "date", 12, "Vacía si no pagó", "Fecha en que se recibió el pago.", "ledger.payments[].date", example=dt.date(2025, 7, 14)),
        Col("paid", "Monto pagado (L)", "O", "money", 12, "Vacío o 0 si no pagó", "Total pagado ese mes (interés + capital).", "ledger.paid", example=2424.33),
        Col("interest", "Interés del mes (L) — opcional", "O", "money", 13, "Si lo deja vacío: saldo × tasa", "Interés que anotó la directiva. Si se deja vacío, se calcula saldo anterior × tasa mensual.", "ledger.interest", example=625),
        Col("book_balance", "Saldo según su libro (L) — opcional", "O", "money", 14, "Se respeta si lo escribe", "Saldo después del pago según el libro. Si lo escribe, el sistema lo respeta y ajusta el interés.", "ledger.closing", example=48200.67),
        Col("ref", "Recibo o referencia", "O", "text", 13, "", "Número de recibo o transferencia.", "ledger.payments[].ref", example="Recibo 0456"),
        Col("note", "Nota", "O", "text", 22, "", "Observación (pagos dobles, acuerdos…).", "ledger.note"),
        Col("borrower", "Deudor", "C", "text", 22, "", "Nombre del deudor (hojas 03 y 01).",
            formula=lambda r, p, c: f'=IF(${c("loan")}{r}="","",IFERROR({loan_lookup("$" + c("loan") + str(r), "borrower_name")},"¿?"))'),
        Col("opening", "Saldo anterior (L)", "C", "money", 12, "", "Saldo final de la fila anterior del mismo préstamo, o el monto del préstamo en la cuota 1.",
            formula=lambda r, p, c: f'=IF(${c("loan")}{r}="","",IF(${c("loan")}{r}=${c("loan")}{p},N(${c("closing")}{p}),IFERROR(N({loan_lookup("$" + c("loan") + str(r), "principal")}),0)))'),
        Col("interest_used", "Interés aplicado (L)", "C", "money", 12, "", "El interés escrito o, si no hay, saldo anterior × tasa.",
            formula=lambda r, p, c: f'=IF(${c("loan")}{r}="","",IF(ISNUMBER(${c("interest")}{r}),${c("interest")}{r},ROUND(N(${c("opening")}{r})*IFERROR({loan_lookup("$" + c("loan") + str(r), "rate")},0),2)))'),
        Col("capital", "Capital (L)", "C", "money", 12, "", "Pago menos interés (negativo si el interés se sumó al saldo).",
            formula=lambda r, p, c: f'=IF(${c("loan")}{r}="","",N(${c("paid")}{r})-N(${c("interest_used")}{r}))'),
        Col("closing", "Saldo final (L)", "C", "money", 12, "", "Saldo de su libro, o saldo anterior + interés − pago.",
            formula=lambda r, p, c: f'=IF(${c("loan")}{r}="","",IF(ISNUMBER(${c("book_balance")}{r}),${c("book_balance")}{r},ROUND(N(${c("opening")}{r})+N(${c("interest_used")}{r})-N(${c("paid")}{r}),2)))'),
    ],
    errs=p_errs, warns=p_warns,
)

# ───────── 05 Caja y bancos ─────────
SHEETS[S05] = dict(
    title="05 · Caja y bancos (saldos a la fecha de corte)",
    intro="Una fila por cuenta de banco o caja, con su saldo exacto a la fecha de corte (hoja 00). Ya están las cuentas que conoce el sistema: corrija nombres y números, y escriba los saldos.",
    cols=[
        Col("code", "Código *", "R", "text", 13, "Corto, sin espacios", "Código corto de la cuenta (GENERAL, NAVIDENO, SPINOFF).", "treasury.code", example="BANCO_X"),
        Col("name", "Nombre de la cuenta *", "R", "text", 40, "", "Nombre como aparecerá en el sistema.", "treasury.name", example="Banco de ejemplo — cuenta de ahorro"),
        Col("kind", "Tipo *", "R", "text", 9, "Lista", "Banco o caja.", "treasury.kind", "L_TipoCuenta", "Banco"),
        Col("institution", "Institución", "O", "text", 22, "", "Banco o cooperativa.", "treasury.name", example="Banco de ejemplo"),
        Col("account_number", "Número de cuenta", "O", "text", 15, "", "Número de la cuenta.", "treasury.name", example="0000000000"),
        Col("balance", "Saldo (L) *", "R", "money", 14, "A la fecha de corte", "Saldo según el estado de cuenta o el arqueo.", "treasury.opening_balance", example=10000),
        Col("balance_date", "Fecha del saldo *", "R", "date", 12, "dd/mm/aaaa", "Debe ser la fecha de corte.", "ledger.entry.date", example=dt.date(2026, 6, 30)),
        Col("notes", "Notas", "O", "text", 30, "", "Observaciones (estado de cuenta, arqueo…).", ""),
    ],
    errs=lambda r, p, c: [
        (f'${c("code")}{r}=""', msg("Falta el código")),
        (f'AND(${c("code")}{r}<>"",COUNTIF({rng(S05, "code")},${c("code")}{r})>1)', msg("Código repetido")),
        (f'ISNUMBER(FIND(" ",${c("code")}{r}))', msg("El código no lleva espacios")),
        (f'${c("name")}{r}=""', msg("Falta el nombre")),
        (f'${c("kind")}{r}=""', msg("Falta el tipo")),
        (f'NOT(ISNUMBER(${c("balance")}{r}))', msg("Falta el saldo")),
        (f'NOT(ISNUMBER(${c("balance_date")}{r}))', msg("Falta la fecha del saldo o no es válida")),
    ],
    warns=lambda r, p, c: [
        (f'AND(ISNUMBER(${c("balance_date")}{r}),{P["P_FechaCorte"]}<>"",${c("balance_date")}{r}<>{P["P_FechaCorte"]})', msg("La fecha del saldo no es la fecha de corte")),
        (f'AND(ISNUMBER(${c("balance")}{r}),${c("balance")}{r}<0)', msg("Saldo negativo")),
    ],
    prefill=[
        ["GENERAL", "General", "Banco", "Cooperativa Arsenault", "40009431", None, None, "Cuenta principal: aportes, pagos y desembolsos"],
        ["NAVIDENO", "Navideño", "Banco", "Cooperativa Arsenault", None, None, None, "Ahorro navideño de los socios"],
        ["SPINOFF", "SPIN OFF", "Caja", None, None, None, None, "Préstamos eventuales"],
    ],
)

# ───────── 06 Cierres ─────────
D = dt.date
PERIODS = [  # De apps/api/src/import/historico.ts (informes aprobados por la asamblea).
    ("2013-2021", "Período 2013 – enero 2021 (administración anterior)", D(2013, 6, 1), D(2021, 2, 1), "Causado", "Informe COOMUDH período 2022-2023 (balance general al 1 de enero de 2021)",
     dict(members=7, capital_social=21460.00, patrimonio=97455.00, cartera=29500.00, efectivo_bancos=67955.00, dividendos=75974.61, ingresos_total=99119.50)),
    ("2021-2022", "Período febrero 2021 – febrero 2022", D(2021, 2, 1), D(2022, 1, 1), "Causado", "Informe COOMUDH período 2022-2023 (balance general al 1 de febrero de 2022)",
     dict(members=8, capital_social=26660.00, patrimonio=130073.35, cartera=100503.40, efectivo_bancos=29569.95, dividendos=27418.35, ingresos_total=27418.35, prestamos_otorgados=11)),
    ("2022-2023", "Período 13 feb 2022 – 15 feb 2023", D(2022, 1, 1), D(2023, 2, 15), "Causado", "Informe COOMUDH período 2022-2023 y Acta No. 3",
     dict(members=24, capital_social=200134.53, patrimonio=336919.40, cartera=313619.58, efectivo_bancos=21068.09, ingresos_prestamos=34024.10, ingresos_otros=322.58, ingresos_total=34346.68, gastos=954.77, dividendos=33391.91, excedente=0)),
    ("2023-2024", "Período 16 feb 2023 – 3 ene 2024", D(2023, 2, 15), D(2024, 1, 3), "Causado", "Informe financiero COOMUDH 2023 y Acta No. 4",
     dict(members=32, capital_social=439560.12, patrimonio=644054.86, cartera=527257.28, efectivo_bancos=116797.58, ingresos_prestamos=60728.25, ingresos_spin_off=3772.00, ingresos_otros=426.26, ingresos_total=64926.51, gastos=3157.61, dividendos=61258.49, excedente=510.41, no_identificados=5920.30, prestamos_otorgados=39)),
    ("2024-2025", "Período 4 ene 2024 – 8 may 2025", D(2024, 1, 3), D(2025, 5, 8), "Causado", "Informe de operaciones 2024-2025 y Acta No. 5",
     dict(members=47, capital_social=1108992.74, patrimonio=1534382.80, cartera=1468639.66, cartera_spin_off=23700.00, efectivo_bancos=42043.14, ingresos_prestamos=193070.12, ingresos_spin_off=11160.00, ingresos_otros=1683.80, ingresos_total=205913.92, gastos=0, dividendos=201455.43, excedente=3419.75, no_identificados=22450.85)),
    ("2025-2026", "Período 9 may 2025 – 9 ene 2026", D(2025, 5, 9), D(2026, 1, 9), "Cobrado", "Informe de operaciones mayo 2025 – 9 enero 2026 (Acta No. 6)",
     dict(capital_social=1685184.99, patrimonio=2283660.78, cartera=1882898.74, cartera_spin_off=8350.00, efectivo_bancos=392412.04, ingresos_prestamos=137841.76, ingresos_spin_off=16735.50, ingresos_otros=655.06, ingresos_total=155232.32, gastos=0, dividendos=155232.32, excedente=0, no_identificados=40304.26)),
]
OFFICIAL = [  # clave, encabezado, formato
    ("members", "No. de socios", "int"), ("capital_social", "Capital social (L)", "money"), ("patrimonio", "Patrimonio (L)", "money"),
    ("cartera", "Cartera de préstamos (L)", "money"), ("cartera_spin_off", "Cartera SPIN OFF (L)", "money"), ("efectivo_bancos", "Efectivo y bancos (L)", "money"),
    ("ingresos_prestamos", "Ingresos por préstamos (L)", "money"), ("ingresos_spin_off", "Ingresos SPIN OFF (L)", "money"), ("ingresos_otros", "Otros ingresos (L)", "money"),
    ("ingresos_total", "Total de ingresos (L)", "money"), ("gastos", "Gastos (L)", "money"), ("dividendos", "Dividendos repartidos (L)", "money"),
    ("excedente", "Excedente (L)", "money"), ("no_identificados", "Otros no identificados (L)", "money"), ("prestamos_otorgados", "Préstamos otorgados", "int"),
]


def c_errs(r, p, c):
    A, C, Dd = f"${c('id')}{r}", f"${c('start')}{r}", f"${c('end')}{r}"
    return [
        (f'{A}=""', msg("Falta el id del cierre")),
        (f'AND({A}<>"",COUNTIF({rng(S06, "id")},{A})>1)', msg("Id repetido")),
        (f'${c("label")}{r}=""', msg("Falta el nombre del período")),
        (f'NOT(ISNUMBER({C}))', msg("Falta la fecha de inicio o no es válida")),
        (f'NOT(ISNUMBER({Dd}))', msg("Falta la fecha de fin o no es válida")),
        (f'AND(ISNUMBER({C}),ISNUMBER({Dd}),{Dd}<={C})', msg("La fecha de fin debe ser después del inicio")),
        (f'${c("basis")}{r}=""', msg("Falta la base de la utilidad")),
    ]


def c_warns(r, p, c):
    W, V = f"${c('diff')}{r}", f"${c('div_02')}{r}"
    return [
        (f'AND(ISNUMBER({W}),ABS({W})>1)', f'"Los dividendos de la hoja 02 suman distinto del informe (diferencia "&TEXT({W},"#,##0.00")&"); "'),
        (f'AND(ISNUMBER({V}),{V}=0)', msg("No hay dividendos capitalizados en la hoja 02 para este cierre")),
        (f'AND(ISNUMBER(${c("start")}{r}),ISNUMBER(${c("end")}{p}),${c("start")}{r}<${c("end")}{p})', msg("Empieza antes de que termine el cierre anterior")),
    ]


SHEETS[S06] = dict(
    title="06 · Cierres de período (cifras oficiales de cada asamblea)",
    intro="Una fila por período cerrado, en orden. Ya vienen las cifras de los informes que tiene el sistema: verifíquelas y agregue los períodos que falten. "
          "Los dividendos de cada socio no van aquí: son los movimientos «Dividendo capitalizado» de la hoja 02.",
    cols=[
        Col("id", "Id del cierre *", "R", "text", 11, "2025-2026", "Identificador corto del período. Se usa en las hojas 02 y 07.", "closing.id", example="EJEMPLO"),
        Col("label", "Nombre del período *", "R", "text", 34, "", "Nombre que aparecerá en los informes.", "closing.label", example="Período de ejemplo"),
        Col("start", "Fecha de inicio *", "R", "date", 12, "dd/mm/aaaa", "Primer día del período (o fin del cierre anterior).", "closing.start", example=dt.date(2026, 1, 9)),
        Col("end", "Fecha de fin *", "R", "date", 12, "dd/mm/aaaa", "Fecha del cierre; es la fecha de capitalización de los dividendos.", "closing.end", example=dt.date(2026, 12, 31)),
        Col("basis", "Base de la utilidad *", "R", "text", 10, "Lista", "Cobrado o causado (ver hoja 00).", "closing.income.basis", "L_BaseUtilidad", "Cobrado"),
        Col("source", "Acta o informe (fuente)", "O", "text", 34, "", "De dónde salen las cifras.", "closing.official.source", example="Informe de operaciones y Acta No. 7"),
        *[Col(k, h, "O", f, 13, "Del informe", f"{h} según el informe aprobado.", f"closing.official.{k}") for k, h, f in OFFICIAL],
        Col("div_02", "Dividendos en la hoja 02 (L)", "C", "money", 14, "", "Suma de los dividendos capitalizados de la hoja 02 para este cierre.",
            formula=lambda r, p, c: (f'=IF(${c("id")}{r}="","",SUMIFS({rng(S02, "amount")},{rng(S02, "kind")},"Dividendo capitalizado",{rng(S02, "closing")},${c("id")}{r})'
                                     f'+IF(ISNUMBER(${c("end")}{r}),SUMIFS({rng(S02, "amount")},{rng(S02, "kind")},"Dividendo capitalizado",{rng(S02, "closing")},"",{rng(S02, "date")},${c("end")}{r}),0))')),
        Col("diff", "Diferencia con el informe (L)", "C", "money", 13, "Informe − hoja 02", "Dividendos del informe menos los de la hoja 02.",
            formula=lambda r, p, c: f'=IF(AND(ISNUMBER(${c("dividendos")}{r}),ISNUMBER(${c("div_02")}{r})),ROUND(${c("dividendos")}{r}-${c("div_02")}{r},2),"")'),
    ],
    errs=c_errs, warns=c_warns,
    prefill=[[pid, label, s, e, basis, src, *[o.get(k) for k, _h, _f in OFFICIAL]] for pid, label, s, e, basis, src, o in PERIODS],
)

# ───────── 07 Ingresos y gastos ─────────
SHEETS[S07] = dict(
    title="07 · Otros ingresos y gastos de cada cierre",
    intro="Ingresos que no salen de los préstamos (intereses de las cuentas, SPIN OFF) y gastos de cada período, tal como aparecen en el informe. Ya vienen los de los informes conocidos.",
    cols=[
        Col("closing", "Id del cierre *", "R", "text", 11, "De la hoja 06", "Período al que pertenece.", "closing.id", "L_Cierres", "EJEMPLO"),
        Col("kind", "Tipo *", "R", "text", 9, "Lista", "Ingreso o gasto.", "closing.income.other / closing.expenses", "L_IngresoGasto", "Ingreso"),
        Col("concept", "Concepto *", "R", "text", 46, "", "Descripción como en el informe.", "name", example="Intereses de las cuentas en la Cooperativa Arsenault"),
        Col("amount", "Monto (L) *", "R", "money", 13, "Positivo", "Monto del ingreso o gasto.", "amount", example=655.06),
        Col("notes", "Notas", "O", "text", 30, "", "Observaciones.", ""),
    ],
    errs=lambda r, p, c: [
        (f'${c("closing")}{r}=""', msg("Falta el cierre")),
        (f'AND(${c("closing")}{r}<>"",ISNA(MATCH(${c("closing")}{r},{rng(S06, "id")},0)))', msg("El cierre no existe en 06 Cierres")),
        (f'${c("kind")}{r}=""', msg("Falta el tipo")),
        (f'LEN(${c("concept")}{r})<2', msg("Falta el concepto")),
        (f'NOT(ISNUMBER(${c("amount")}{r}))', msg("Falta el monto")),
        (f'AND(ISNUMBER(${c("amount")}{r}),${c("amount")}{r}<0)', msg("El monto no puede ser negativo")),
    ],
    warns=lambda r, p, c: [],
    prefill=[
        ["2022-2023", "Ingreso", "Intereses de las cuentas en la Cooperativa Arsenault", 322.58, ""],
        ["2022-2023", "Gasto", "Papelería y materiales", 954.77, ""],
        ["2023-2024", "Ingreso", "SPIN OFF (préstamos eventuales)", 3772.00, ""],
        ["2023-2024", "Ingreso", "Intereses de las cuentas en la Cooperativa Arsenault", 426.26, ""],
        ["2023-2024", "Gasto", "Pago de dividendos al socio que se retiró y ajustes", 3157.61, ""],
        ["2024-2025", "Ingreso", "SPIN OFF (préstamos eventuales)", 11160.00, ""],
        ["2024-2025", "Ingreso", "Intereses de las cuentas en la Cooperativa Arsenault", 1683.80, ""],
        ["2025-2026", "Ingreso", "SPIN OFF (préstamos eventuales)", 16735.50, ""],
        ["2025-2026", "Ingreso", "Intereses de las cuentas en la Cooperativa Arsenault", 655.06, ""],
    ],
)

# ───────── 08 Usuarios ─────────
SHEETS[S08] = dict(
    title="08 · Usuarios del sistema y del portal del socio (opcional)",
    intro="Personas que entrarán al sistema. NO escriba contraseñas: el sistema asigna una temporal que se cambia al primer ingreso. "
          "Para que un socio vea su cuenta en el portal, use el rol «Socio (portal)» y su código.",
    cols=[
        Col("username", "Usuario *", "R", "text", 16, "Sin espacios", "Nombre de usuario para entrar (mínimo 3 letras, sin espacios).", "user.username", example="mperez"),
        Col("display_name", "Nombre para mostrar *", "R", "text", 24, "", "Nombre completo.", "user.display_name", example="María José Pérez"),
        Col("role", "Rol *", "R", "text", 18, "Lista", "Gerente: todo. Operador: cobros y solicitudes. Consulta: solo ver. Administrador técnico: usuarios y respaldos. Socio: solo su cuenta.", "user.role", "L_Rol", "Socio (portal)"),
        Col("member_code", "Código del afiliado", "O", "text", 12, "Solo rol Socio", "Afiliado cuya cuenta puede ver (hoja 01).", "user.member_id", "L_Codigos", "S-0000", strict=False),
        Col("active", "Activo", "O", "text", 8, "Sí / No", "Si se deja vacío: Sí.", "user.active", "L_SiNo", "Sí"),
        Col("notes", "Notas", "O", "text", 28, "", "Observaciones.", ""),
    ],
    errs=lambda r, p, c: [
        (f'LEN(${c("username")}{r})<3', msg("El usuario debe tener al menos 3 caracteres")),
        (f'ISNUMBER(FIND(" ",${c("username")}{r}))', msg("El usuario no lleva espacios")),
        (f'AND(${c("username")}{r}<>"",COUNTIF({rng(S08, "username")},${c("username")}{r})>1)', msg("Usuario repetido")),
        (f'${c("display_name")}{r}=""', msg("Falta el nombre")),
        (f'${c("role")}{r}=""', msg("Falta el rol")),
        (f'AND(${c("role")}{r}="Socio (portal)",${c("member_code")}{r}="")', msg("Indique el código del afiliado")),
        (f'AND(${c("member_code")}{r}<>"",ISNA(MATCH(${c("member_code")}{r},{rng(S01, "code")},0)))', msg("El código no existe en 01 Afiliados")),
        (f'AND(${c("member_code")}{r}<>"",COUNTIF({rng(S08, "member_code")},${c("member_code")}{r})>1)', msg("Ese afiliado ya tiene otro usuario")),
    ],
    warns=lambda r, p, c: [
        (f'AND(${c("member_code")}{r}<>"",${c("role")}{r}<>"Socio (portal)")', msg("Solo el rol Socio se vincula a un afiliado")),
    ],
)

# ───────── Letras de columna ─────────
for name, sh in SHEETS.items():
    sh["cols"] = sh["cols"] + review_cols(name, sh["errs"], sh["warns"])
    for i, col in enumerate(sh["cols"], start=1):
        col.letter = get_column_letter(i)
        L[(name, col.key)] = col.letter

# ───────── Libro ─────────
wb = Workbook()
wb.remove(wb.active)
wb.calculation = CalcProperties(fullCalcOnLoad=True)


def style_cell(cell, font=F_BASE, fill=None, fmt=None, align=None, border=True):
    cell.font = font
    if fill:
        cell.fill = fill
    if fmt:
        cell.number_format = fmt
    if align:
        cell.alignment = align
    if border:
        cell.border = BOX


def add_name(name, ref):
    wb.defined_names[name] = DefinedName(name, attr_text=ref)


def add_list_validation(ws, col, first, last, list_name, strict=True):
    dv = DataValidation(type="list", formula1=list_name, allow_blank=True, showErrorMessage=True,
                        errorStyle="stop" if strict else "warning",
                        errorTitle="Valor fuera de la lista", error="Elija un valor de la lista desplegable.")
    dv.add(f"{col}{first}:{col}{last}")
    ws.add_data_validation(dv)


def add_type_validation(ws, col, first, last, fmt):
    if fmt == "date":
        lo = serial(dt.date(1920, 1, 1)) if col == L[(S01, "birth_date")] and ws.title == S01 else serial(dt.date(2010, 1, 1))
        dv = DataValidation(type="date", operator="between", formula1=str(lo), formula2=str(serial(dt.date(2035, 12, 31))),
                            allow_blank=True, showErrorMessage=True, errorTitle="Fecha no válida", error="Escriba una fecha dd/mm/aaaa.")
    elif fmt in ("money", "pct"):
        dv = DataValidation(type="decimal", operator="greaterThanOrEqual", formula1="0", allow_blank=True, showErrorMessage=True,
                            errorTitle="Número no válido", error="Escriba un número sin signo (sin «L», sin texto).")
    elif fmt == "int":
        dv = DataValidation(type="whole", operator="greaterThanOrEqual", formula1="0", allow_blank=True, showErrorMessage=True,
                            errorTitle="Número no válido", error="Escriba un número entero.")
    else:
        return
    dv.add(f"{col}{first}:{col}{last}")
    ws.add_data_validation(dv)


def status_formatting(ws, ref):
    for text, bg, fg in (("ERROR", "FFC7CE", "9C0006"), ("AVISO", "FFEB9C", "9C5700"), ("OK", "C6EFCE", "006100")):
        ws.conditional_formatting.add(ref, CellIsRule(operator="equal", formula=[f'"{text}"'], fill=PatternFill("solid", fgColor=bg), font=Font(name=FONT, bold=True, color=fg)))


def build_data_sheet(name):
    sh = SHEETS[name]
    ws = wb.create_sheet(name)
    cols, last = sh["cols"], LAST[name]
    ncols = len(cols)
    lastL = get_column_letter(ncols)
    c = lambda key: L[(name, key)]  # noqa: E731

    ws["A1"] = sh["title"]
    ws["A1"].font = F_TITLE
    ws.row_dimensions[1].height = 24
    ws["A2"] = sh["intro"]
    ws["A2"].font = F_INTRO
    ws["A2"].alignment = Alignment(wrap_text=True, vertical="top")
    ws.merge_cells(f"A2:{get_column_letter(min(ncols, 14))}2")
    ws.row_dimensions[2].height = 40
    ws.row_dimensions[HINT].height = 36
    ws.row_dimensions[HEAD].height = 42

    for col in cols:
        L_ = col.letter
        ws.column_dimensions[L_].width = col.width
        h = ws[f"{L_}{HINT}"]
        h.value = col.hint or None
        style_cell(h, F_HINT, FILL["hint"], align=Alignment(wrap_text=True, vertical="top"))
        e = ws[f"{L_}{EX}"]
        e.value = col.example if col.kind != "C" else "—"
        style_cell(e, F_EX, FILL["ex"], FMT[col.fmt] if col.kind != "C" else None)
        hd = ws[f"{L_}{HEAD}"]
        hd.value = col.header
        style_cell(hd, F_HEAD, FILL[col.kind], align=Alignment(wrap_text=True, vertical="center", horizontal="center"))
    ws[f"A{EX}"].comment = Comment("Fila de ejemplo: muestra el formato y no se importa. Sus datos empiezan en la fila 6.", "COOMUDH")

    for r in range(FIRST, last + 1):
        p = r - 1
        for col in cols:
            cell = ws[f"{col.letter}{r}"]
            if col.kind == "C":
                cell.value = col.formula(r, p, c)
                font = F_ERR if col.key == "errores" else F_WARN if col.key == "avisos" else F_CALC
                style_cell(cell, font, FILL["calc"], FMT[col.fmt], border=False)
            else:
                style_cell(cell, F_BASE, None, FMT[col.fmt], border=False)

    for i, row in enumerate(sh.get("prefill", [])):
        for col, v in zip([x for x in cols if x.kind != "C"], row):
            if v is not None:
                ws[f"{col.letter}{FIRST + i}"].value = v

    for col in cols:
        if col.kind == "C":
            continue
        if col.lst:
            add_list_validation(ws, col.letter, FIRST, last, col.lst, col.strict and col.lst.startswith("L_") and col.lst not in ("L_Cierres", "L_Prestamos", "L_Codigos"))
        else:
            add_type_validation(ws, col.letter, FIRST, last, col.fmt)
    status_formatting(ws, f"{c('estado')}{FIRST}:{c('estado')}{last}")
    ws.freeze_panes = f"B{FIRST}"
    ws.auto_filter.ref = f"A{HEAD}:{lastL}{last}"
    ws.sheet_view.zoomScale = 90
    return ws


def build_params():
    ws = wb.create_sheet(S00)
    ws["A1"] = "00 · Parámetros de la cooperativa"
    ws["A1"].font = F_TITLE
    ws["A2"] = ("Valores que el sistema usa para calcular. Ya están los vigentes según las actas: confírmelos con la junta y corrija lo que haya cambiado. "
                "La fecha de corte es obligatoria: es el último día con datos completos en este archivo.")
    ws["A2"].font = F_INTRO
    ws["A2"].alignment = Alignment(wrap_text=True, vertical="top")
    ws.merge_cells("A2:G2")
    ws.row_dimensions[2].height = 40
    heads = [("Parámetro", 52, "R"), ("Valor", 22, "R"), ("Formato", 22, "C"), ("Descripción", 60, "C"), ("¿Confirmado por la junta?", 13, "O"), ("Notas", 30, "O"), ("Estado", 10, "C")]
    for i, (h, w, k) in enumerate(heads, start=1):
        cell = ws.cell(HEAD, i, h)
        style_cell(cell, F_HEAD, FILL[k], align=Alignment(wrap_text=True, vertical="center", horizontal="center"))
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.row_dimensions[HEAD].height = 32
    for name, label, value, fmt, desc, field, required in PARAMS:
        r = PARAM_ROW[name]
        style_cell(ws.cell(r, 1, label + (" *" if required else "")), Font(name=FONT, size=10, bold=required))
        v = ws.cell(r, 2, value)
        style_cell(v, F_BASE, FILL["req"] if required else None, FMT[fmt], Alignment(horizontal="left"))
        style_cell(ws.cell(r, 3, FMT_DESC[fmt]), F_HINT, FILL["calc"])
        style_cell(ws.cell(r, 4, desc), Font(name=FONT, size=9, color="404040"), FILL["calc"], align=Alignment(wrap_text=True, vertical="top"))
        style_cell(ws.cell(r, 5), F_BASE)
        style_cell(ws.cell(r, 6), F_BASE)
        st = ws.cell(r, 7, f'=IF(B{r}="","{"FALTA" if required else "—"}","OK")')
        style_cell(st, F_CALC, FILL["calc"])
        add_name(name, P[name])
    last = FIRST + len(PARAMS) - 1
    dv = DataValidation(type="list", formula1="L_SiNo", allow_blank=True)
    dv.add(f"E{FIRST}:E{last}")
    ws.add_data_validation(dv)
    base = DataValidation(type="list", formula1="L_BaseUtilidad", allow_blank=False)
    base.add(f"B{PARAM_ROW['P_Base']}")
    ws.add_data_validation(base)
    fc = DataValidation(type="date", operator="between", formula1=str(serial(dt.date(2020, 1, 1))), formula2=str(serial(dt.date(2035, 12, 31))),
                        showErrorMessage=True, error="Escriba una fecha dd/mm/aaaa.")
    fc.add(f"B{PARAM_ROW['P_FechaCorte']}")
    ws.add_data_validation(fc)
    for t, bg, fg in (("FALTA", "FFC7CE", "9C0006"), ("OK", "C6EFCE", "006100")):
        ws.conditional_formatting.add(f"G{FIRST}:G{last}", CellIsRule(operator="equal", formula=[f'"{t}"'], fill=PatternFill("solid", fgColor=bg), font=Font(name=FONT, bold=True, color=fg)))
    ws.freeze_panes = f"B{FIRST}"
    return ws


def build_lists():
    ws = wb.create_sheet("LISTAS")
    ws["A1"] = "Listas de valores permitidos (no modificar: las usan las listas desplegables)"
    ws["A1"].font = Font(name=FONT, size=11, bold=True)
    for i, (name, values) in enumerate(LISTS.items(), start=1):
        col = get_column_letter(i)
        style_cell(ws[f"{col}3"], Font(name=FONT, size=9, bold=True, color="FFFFFF"), FILL["C"])
        ws[f"{col}3"].value = name.replace("L_", "")
        for j, v in enumerate(values, start=4):
            style_cell(ws[f"{col}{j}"], F_BASE)
            ws[f"{col}{j}"].value = v
        ws.column_dimensions[col].width = max(14, max(len(v) for v in values) + 2)
        add_name(name, f"LISTAS!${col}$4:${col}${3 + len(values)}")
    add_name("L_Cierres", rng(S06, "id"))
    add_name("L_Prestamos", rng(S03, "number"))
    add_name("L_Codigos", rng(S01, "code"))
    ws.sheet_properties.tabColor = "A6A6A6"


def build_summary():
    ws = wb.create_sheet("RESUMEN", 1)
    ws["A1"] = "Resumen y revisión antes de enviar"
    ws["A1"].font = F_TITLE
    ws["A2"] = "Se actualiza solo. Envíe el archivo cuando no queden errores (los avisos se pueden enviar, pero conviene revisarlos)."
    ws["A2"].font = F_INTRO
    for i, (h, w) in enumerate([("Hoja", 34), ("Filas con datos", 14), ("OK", 10), ("Avisos", 10), ("Errores", 10)], start=1):
        style_cell(ws.cell(4, i, h), F_HEAD, FILL["R"], align=Alignment(horizontal="center", vertical="center", wrap_text=True))
        ws.column_dimensions[get_column_letter(i)].width = w
    r = 5
    rows = []
    for name in (S01, S02, S03, S04, S05, S06, S07, S08):
        est = rng(name, "estado")
        vals = [name, f'=COUNTIF({est},"?*")', f'=COUNTIF({est},"OK")', f'=COUNTIF({est},"AVISO")', f'=COUNTIF({est},"ERROR")']
        for i, v in enumerate(vals, start=1):
            style_cell(ws.cell(r, i, v), F_BASE, fmt="#,##0" if i > 1 else None)
        rows.append(r)
        r += 1
    style_cell(ws.cell(r, 1, f"{S00}: datos obligatorios que faltan"), F_BASE)
    style_cell(ws.cell(r, 5, f"=COUNTIF('{S00}'!$G${FIRST}:$G${FIRST + len(PARAMS) - 1},\"FALTA\")"), F_BASE, fmt="#,##0")
    for i in (2, 3, 4):
        style_cell(ws.cell(r, i), F_BASE)
    err_total = f"SUM(E{rows[0]}:E{r})"
    r += 2
    style_cell(ws.cell(r, 1, "¿Listo para enviar?"), Font(name=FONT, size=12, bold=True))
    ready = ws.cell(r, 2, f'=IF({err_total}=0,"SÍ","NO: quedan "&{err_total}&" errores")')
    style_cell(ready, Font(name=FONT, size=12, bold=True))
    ws.merge_cells(start_row=r, start_column=2, end_row=r, end_column=5)
    ws.conditional_formatting.add(f"B{r}", CellIsRule(operator="equal", formula=['"SÍ"'], fill=PatternFill("solid", fgColor="C6EFCE"), font=Font(name=FONT, size=12, bold=True, color="006100")))
    ws.conditional_formatting.add(f"B{r}", CellIsRule(operator="notEqual", formula=['"SÍ"'], fill=PatternFill("solid", fgColor="FFC7CE"), font=Font(name=FONT, size=12, bold=True, color="9C0006")))
    for rr in rows:
        ws.conditional_formatting.add(f"E{rr}", CellIsRule(operator="greaterThan", formula=["0"], fill=PatternFill("solid", fgColor="FFC7CE"), font=Font(name=FONT, bold=True, color="9C0006")))
        ws.conditional_formatting.add(f"D{rr}", CellIsRule(operator="greaterThan", formula=["0"], fill=PatternFill("solid", fgColor="FFEB9C"), font=Font(name=FONT, color="9C5700")))

    r += 2
    style_cell(ws.cell(r, 1, "Cifras para cotejar con sus registros"), F_HEAD, FILL["R"])
    style_cell(ws.cell(r, 2, "Valor"), F_HEAD, FILL["R"])
    r += 1
    figures = [
        ("Fecha de corte", f"={P['P_FechaCorte']}", "DD/MM/YYYY"),
        ("Socios (todos)", f'=COUNTIF({rng(S01, "kind")},"Socio")', "#,##0"),
        ("Socios activos", f'=COUNTIFS({rng(S01, "kind")},"Socio",{rng(S01, "status")},"Activo")', "#,##0"),
        ("Clientes (no socios)", f'=COUNTIF({rng(S01, "kind")},"Cliente")', "#,##0"),
        ("Capital social: saldo total de aportaciones (L)", f'=SUM({rng(S01, "bal_aportes")})', "#,##0.00"),
        ("Ahorro navideño: saldo total (L)", f'=SUM({rng(S01, "bal_navideno")})', "#,##0.00"),
        ("Préstamos registrados", f'=COUNTIF({rng(S03, "number")},"?*")', "#,##0"),
        ("Préstamos vigentes", f'=COUNTIF({rng(S03, "status")},"Vigente")', "#,##0"),
        ("Cartera: saldo de préstamos vigentes (L)", f'=SUMIFS({rng(S03, "balance")},{rng(S03, "status")},"Vigente")', "#,##0.00"),
        ("Caja y bancos: total (L)", f'=SUM({rng(S05, "balance")})', "#,##0.00"),
    ]
    for label, f, fmt in figures:
        style_cell(ws.cell(r, 1, label), F_BASE)
        style_cell(ws.cell(r, 2, f), F_CALC, FILL["calc"], fmt, Alignment(horizontal="right"))
        r += 1
    ws.sheet_properties.tabColor = "70AD47"


def build_readme():
    ws = wb.create_sheet("LEEME", 0)
    ws.column_dimensions["A"].width = 4
    ws.column_dimensions["B"].width = 110
    lines = [
        ("t", "Plantilla de importación de datos — COOMUDH"),
        ("p", "Este archivo sirve para pasar al sistema los datos reales de la cooperativa. Cada hoja es un tipo de dato. "
              "Las columnas grises de la derecha revisan cada fila y la hoja RESUMEN dice si el archivo está listo para enviar."),
        ("h", "Orden para llenarlo"),
        ("n", "1. 00 Parámetros — confirme los valores vigentes y escriba la FECHA DE CORTE (último día con datos completos)."),
        ("n", "2. 01 Afiliados — todos los socios y clientes, cada uno con su código (S-0001… socios, C-0001… clientes)."),
        ("n", "3. 02 Cuenta de ahorro — el registro de cuenta de cada socio: aportes, retiros, dividendos capitalizados y ahorro navideño."),
        ("n", "4. 03 Préstamos — un renglón por préstamo (vigentes, pagados, refinanciados y SPIN OFF), con los datos del pagaré."),
        ("n", "5. 04 Pagos de préstamos — la tabla real de cada préstamo, mes por mes, como en el libro de amortizaciones."),
        ("n", "6. 05 Caja y bancos — el saldo de cada cuenta a la fecha de corte."),
        ("n", "7. 06 Cierres y 07 Ingresos y gastos — ya traen las cifras de los informes conocidos: verifíquelas y agregue lo que falte."),
        ("n", "8. 08 Usuarios (opcional) — quién entra al sistema y qué socios tendrán acceso al portal."),
        ("n", "9. Revise RESUMEN: «¿Listo para enviar?» debe decir SÍ."),
        ("h", "Colores"),
        ("c", "R", "Encabezado azul oscuro con * = obligatorio."),
        ("c", "O", "Encabezado azul claro = opcional (si lo tiene, mejor)."),
        ("c", "C", "Encabezado gris = se calcula solo. No escriba en esas columnas."),
        ("c", "ex", "Fila 4 (gris azulado) = ejemplo. No se importa; sus datos empiezan en la fila 6."),
        ("h", "Reglas para que se importe bien"),
        ("n", "• Fechas como fecha de Excel (dd/mm/aaaa), no como texto. Si una fecha queda alineada a la izquierda, Excel la tomó como texto."),
        ("n", "• Montos solo con números: sin «L», sin «Lps», sin espacios. Decimales con punto. Los retiros se escriben en positivo: el tipo dice que restan."),
        ("n", "• Tasas como porcentaje mensual: 1.25%, 5%, 2.5%."),
        ("n", "• Use las listas desplegables. Los códigos (S-0001, P-0001, 2025-2026) deben escribirse igual en todas las hojas."),
        ("n", "• 02 va ordenada por código y luego por fecha; 04 por préstamo y luego por cuota (1, 2, 3…). Puede usar Datos → Ordenar sobre las filas desde la 6."),
        ("n", "• Para traer datos de sus hojas actuales: copie y use Pegado especial → Valores, para no arrastrar formatos ni fórmulas."),
        ("n", "• No cambie nombres de hojas ni de columnas, no inserte ni borre columnas, y no combine celdas."),
        ("n", "• Si se acaban las filas con fórmulas, copie la última fila hacia abajo (las columnas grises incluidas)."),
        ("n", "• Un préstamo refinanciado o reestructurado se marca así en 03 con el número del préstamo nuevo; no registre el traslado del saldo como pago en 04."),
        ("h", "Qué hace el sistema con cada hoja"),
        ("n", "• Afiliados → fichas de socios y clientes (con identidad, RTN y contacto, que la importación anterior no traía)."),
        ("n", "• Cuenta de ahorro → «Registro de cuenta» y ahorro navideño de cada socio, con saldo corrido; base para los dividendos."),
        ("n", "• Préstamos + Pagos → cada préstamo con su tabla del pagaré y su tabla real; de ahí salen el saldo, el atraso y el monto para cancelar."),
        ("n", "• Caja y bancos → saldos de apertura de tesorería. Cierres → historial de dividendos e informes anuales con las cifras oficiales al lado."),
        ("h", "Privacidad"),
        ("n", "Este archivo, una vez lleno, contiene datos personales (identidad, RTN, teléfonos, saldos). Compártalo solo por un medio privado y "
              "no lo suba a grupos ni a carpetas públicas. No escriba contraseñas en ninguna hoja."),
        ("h", "Detalle de cada columna"),
        ("n", "La hoja DICCIONARIO describe cada columna: si es obligatoria, el formato, los valores permitidos y el dato del sistema al que va."),
    ]
    r = 1
    for kind, *rest in lines:
        if kind == "t":
            ws.cell(r, 2, rest[0]).font = Font(name=FONT, size=16, bold=True, color="1F3864")
            ws.row_dimensions[r].height = 28
        elif kind == "h":
            r += 1
            ws.cell(r, 2, rest[0]).font = Font(name=FONT, size=12, bold=True, color="1F4E78")
        elif kind == "c":
            sw = ws.cell(r, 1)
            sw.fill = FILL[rest[0]]
            sw.border = BOX
            ws.cell(r, 2, rest[1]).font = F_BASE
        else:
            cell = ws.cell(r, 2, rest[0])
            cell.font = F_BASE
            cell.alignment = Alignment(wrap_text=True, vertical="top")
            if len(rest[0]) > 115:
                ws.row_dimensions[r].height = 15 * (len(rest[0]) // 110 + 1)
        r += 1
    ws.sheet_properties.tabColor = "1F4E78"
    ws.sheet_view.showGridLines = False


def build_dictionary():
    ws = wb.create_sheet("DICCIONARIO")
    ws["A1"] = "Diccionario de datos: qué va en cada columna"
    ws["A1"].font = F_TITLE
    heads = [("Hoja", 22), ("Col.", 6), ("Encabezado", 30), ("Tipo", 12), ("Formato", 24), ("Valores permitidos", 40), ("Descripción", 70), ("Dato del sistema", 34)]
    for i, (h, w) in enumerate(heads, start=1):
        style_cell(ws.cell(3, i, h), F_HEAD, FILL["R"], align=Alignment(wrap_text=True, vertical="center"))
        ws.column_dimensions[get_column_letter(i)].width = w
    r = 4
    kind_label = {"R": "Obligatorio", "O": "Opcional", "C": "Calculado"}
    for name, label, _value, fmt, desc, field, required in PARAMS:
        row = [S00, f"B{PARAM_ROW[name]}", label, kind_label["R" if required else "O"], FMT_DESC[fmt], "Cobrado, Causado" if name == "P_Base" else "", desc, field]
        for i, v in enumerate(row, start=1):
            style_cell(ws.cell(r, i, v), Font(name=FONT, size=9), align=Alignment(wrap_text=True, vertical="top"))
        r += 1
    for name in (S01, S02, S03, S04, S05, S06, S07, S08):
        for col in SHEETS[name]["cols"]:
            values = ""
            if col.lst in LISTS:
                values = ", ".join(LISTS[col.lst])
                if col.lst in SYSTEM_VALUES:
                    values += f"  (sistema: {SYSTEM_VALUES[col.lst]})"
            elif col.lst == "L_Cierres":
                values = "Id de la hoja 06"
            elif col.lst == "L_Codigos":
                values = "Código de la hoja 01"
            elif col.lst == "L_Prestamos":
                values = "No. de préstamo de la hoja 03"
            row = [name, col.letter, col.header, kind_label[col.kind], FMT_DESC[col.fmt], values, col.desc, col.field]
            for i, v in enumerate(row, start=1):
                style_cell(ws.cell(r, i, v), Font(name=FONT, size=9), FILL["calc"] if col.kind == "C" else None, align=Alignment(wrap_text=True, vertical="top"))
            r += 1
    ws.freeze_panes = "A4"
    ws.auto_filter.ref = f"A3:H{r - 1}"
    ws.sheet_properties.tabColor = "A6A6A6"


build_params()
for n in (S01, S02, S03, S04, S05, S06, S07, S08):
    build_data_sheet(n)
build_lists()
build_readme()
build_summary()
build_dictionary()
TAB = {S00: "C65911", S01: "2F5597", S02: "2F5597", S03: "BF8F00", S04: "BF8F00", S05: "548235", S06: "7030A0", S07: "7030A0", S08: "595959"}
for n, color in TAB.items():
    wb[n].sheet_properties.tabColor = color
wb.active = 0
wb.save(OUT)
print(f"Plantilla generada: {OUT}")
