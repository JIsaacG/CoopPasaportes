"""Extrae los datos históricos de COOMUDH desde el respaldo de Excel de la directiva.

Solo lee los archivos del respaldo; escribe un JSON intermedio que consume el importador de la API.
Uso:
    python -I -X utf8 scripts/importar-historico/extraer.py "<carpeta del respaldo COOMUDH>" .import/historico.json

El JSON contiene nombres y saldos reales: queda en .import/ (ignorado por Git) y no debe subirse al repositorio.
No se extraen identidades, RTN, teléfonos ni direcciones.
"""
import datetime as dt
import json
import os
import re
import sys
import unicodedata
import warnings

import openpyxl

warnings.filterwarnings("ignore")

SRC = sys.argv[1]
OUT = sys.argv[2]
AMORT = os.path.join(SRC, "AMORTIZACIONES", "TABLAS DE AMORTIZACIÓN CUOTA NIVELADA.xlsx")
SOCIOS = os.path.join(SRC, "APORTACIONES", "ESTADO DE CUENTA POR SOCIO_AJUSTADO 22-ENE-2026.xlsx")
CARTERA = os.path.join(SRC, "INFORME COOMUDH AÑO 2026-ENERO", "CARTERA DE CLIENTES A 09-enero-2026.xlsx")
INGRESOS = os.path.join(SRC, "INFORME COOMUDH AÑO 2026-ENERO", "INGRESOS TOTALES GENERADOS MAYO 2025 A ENERO 2026.xlsx")

MONTHS = {"ene": 1, "feb": 2, "mar": 3, "abr": 4, "may": 5, "jun": 6, "jul": 7, "ago": 8, "sep": 9, "oct": 10, "0ct": 10, "nov": 11, "n0v": 11, "dic": 12}


def norm(s):
    s = unicodedata.normalize("NFKD", str(s or "")).encode("ascii", "ignore").decode().lower()
    return re.sub(r"\s+", " ", s).strip()


def num(v):
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace(",", "").replace("L.", "").replace("L", "").strip()
    try:
        return float(s)
    except ValueError:
        return None


def iso(d):
    return d.strftime("%Y-%m-%d") if d else None


def parse_date(v):
    """Fecha desde celda: datetime, '17/07/2025', '3 (23-06-2024)', '25/6/2024 de un pago…'."""
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    if v is None:
        return None
    s = str(v)
    m = re.search(r"(\d{1,2})[/-](\d{1,2})[/-](\d{2,5})", s)
    if m:
        d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3)[:4])
        if y < 100:
            y += 2000
        try:
            return dt.date(y, mo, min(d, 28) if mo == 2 and d > 28 else d)
        except ValueError:
            return None
    return None


def add_months(d, k, anchor):
    total = d.year * 12 + d.month - 1 + k
    y, m = divmod(total, 12)
    m += 1
    last = [31, 29 if (y % 4 == 0 and (y % 100 != 0 or y % 400 == 0)) else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
    return dt.date(y, m, min(anchor, last))


# ───────────────────────── Préstamos ─────────────────────────
CUOTA_RE = re.compile(r"=\s*([\w.$]+)\s*/\s*\(\(1-\(1\+([\d.]+)\)\^-(\d+)\)/[\d.]+\)")


def find_blocks(ws):
    """Encabezados de tabla: fila con 'CUOTA NIVELADA (M)' seguida de 'PAGO DE INTER'."""
    blocks = []
    for row in ws.iter_rows():
        for c in row:
            if isinstance(c.value, str) and norm(c.value).startswith("cuota nivelada") and "pagada" not in norm(c.value):
                nxt = ws.cell(row=c.row, column=c.column + 1).value
                if isinstance(nxt, str) and "pago de inter" in norm(nxt):
                    blocks.append((c.row, c.column))
    return blocks


def block_header(wsv, hr, cc):
    """Título, monto y fecha de otorgamiento en las filas sobre el encabezado."""
    title, amount, granted, name = None, None, None, None
    for r in range(hr - 1, max(1, hr - 8), -1):
        for col in range(max(1, cc - 2), cc + 3):
            v = wsv.cell(row=r, column=col).value
            if v is None:
                continue
            n = norm(v)
            if n.startswith("prestamo") and title is None:
                title = str(v).strip()
                m = re.search(r"([\d,]+(?:\.\d+)?)", str(v).replace(" ", ""))
                if m:
                    amount = num(m.group(1))
            elif ("otorgado" in n or n == "fecha" or n.startswith("fecha")) and granted is None:
                granted = parse_date(v) or parse_date(wsv.cell(row=r, column=col + 1).value)
            elif n.startswith("tabla de amort"):
                pass
            elif isinstance(v, str) and len(v) > 8 and name is None and v.isupper() and "PRÉSTAMO" not in v and "TABLA" not in v:
                name = v.strip()
    return title, amount, granted, name


def parse_loan_block(wsf, wsv, hr, cc, sheet, idx):
    pc = cc - 1  # columna del período
    C = {"cuota": cc, "int": cc + 1, "amort": cc + 2, "saldo": cc + 3, "paid": cc + 4, "rint": cc + 5, "rcap": cc + 6, "rsaldo": cc + 7, "fecha": cc + 8, "nota": cc + 9}
    title, amount, granted, name = block_header(wsv, hr, cc)
    warnings_ = []
    r = hr + 1
    # fila 0: saldo inicial
    start_bal = num(wsv.cell(row=r, column=C["rsaldo"]).value) or num(wsv.cell(row=r, column=C["saldo"]).value)
    if start_bal is None:
        return None
    principal = start_bal
    rows = []
    rate, term, cuota = None, None, None
    r += 1
    while r <= wsv.max_row:
        cuota_f = wsf.cell(row=r, column=C["cuota"]).value
        rint_v = wsv.cell(row=r, column=C["rint"]).value
        per = wsv.cell(row=r, column=pc).value
        if isinstance(cuota_f, str) and cuota_f.upper().startswith("=SUM"):
            break
        if per is None and rint_v is None and wsv.cell(row=r, column=C["rsaldo"]).value is None:
            break
        if isinstance(cuota_f, str):
            m = CUOTA_RE.search(cuota_f.replace(" ", ""))
            if m and rate is None:
                rate, term = float(m.group(2)), int(m.group(3))
        rows.append({
            "row": r,
            "label": str(per) if per is not None else "",
            "label_date": iso(parse_date(per)),
            "theo": {k: num(wsv.cell(row=r, column=C[k]).value) for k in ("cuota", "int", "amort", "saldo")},
            "paid_raw": wsv.cell(row=r, column=C["paid"]).value,
            "paid": num(wsv.cell(row=r, column=C["paid"]).value),
            "interest": num(rint_v),
            "capital": num(wsv.cell(row=r, column=C["rcap"]).value),
            "balance": num(wsv.cell(row=r, column=C["rsaldo"]).value),
            "paid_date": iso(parse_date(wsv.cell(row=r, column=C["fecha"]).value)),
            "note": " ".join(str(x) for x in (wsv.cell(row=r, column=C["fecha"]).value, wsv.cell(row=r, column=C["nota"]).value) if isinstance(x, str)).strip(),
        })
        r += 1
    if not rows:
        return None
    if rate is None:
        # tasa desde la fórmula del interés real: =J*(0.0125)*1
        for row_ in rows:
            f = wsf.cell(row=row_["row"], column=C["rint"]).value
            m = re.search(r"\*\(?([\d.]+)\)?\*1", str(f or ""))
            if m:
                rate = float(m.group(1))
                break
    if rate is None:
        rate = 0.0125
        warnings_.append("Tasa no encontrada en las fórmulas; se asume 1.25 %")
    if term is None:
        term = len(rows)
        warnings_.append(f"Plazo no encontrado en las fórmulas; se usan {term} filas")
    cuota = rows[0]["theo"]["cuota"]
    if amount and abs(amount - principal) > 1:
        warnings_.append(f"El título dice L. {amount:,.2f} pero la tabla arranca con L. {principal:,.2f}")
    # Calendario: primera fecha válida de la fila 1, o el otorgamiento + 1 mes.
    first = rows[0]["label_date"]
    first_d = dt.date.fromisoformat(first) if first else None
    if granted and (first_d is None or abs((first_d - granted).days - 30) > 20):
        first_d = add_months(granted, 1, granted.day)
    if first_d is None:
        warnings_.append("Sin fecha de primera cuota")
        return {"sheet": sheet, "block": idx, "title": title, "name": name, "principal": principal, "rate": rate, "term": term, "error": "SIN_FECHA", "warnings": warnings_}
    anchor = first_d.day
    for k, row_ in enumerate(rows):
        row_["n"] = k + 1
        row_["due"] = iso(add_months(first_d, k, anchor))
    disb = granted or add_months(first_d, -1, anchor)
    return {
        "sheet": sheet, "block": idx, "title": title, "name": name, "principal": round(principal, 2), "rate": rate, "term": term,
        "cuota": round(cuota, 2) if cuota else None, "disbursed": iso(disb), "first_due": iso(first_d), "rows": rows, "warnings": warnings_,
    }


def extract_loans():
    wf = openpyxl.load_workbook(AMORT, data_only=False)
    wv = openpyxl.load_workbook(AMORT, data_only=True)
    out = []
    for ws in wf.worksheets:
        if ws.title.lower().startswith("hoja"):
            continue
        wsv = wv[ws.title]
        sheet_name = None
        for row in wsv.iter_rows(min_row=1, max_row=12):
            for c in row:
                if isinstance(c.value, str) and c.value.isupper() and len(c.value) > 10 and "TABLA" not in c.value and "PRÉSTAMO" not in c.value and "PERÍODO" not in c.value:
                    sheet_name = c.value.strip()
                    break
            if sheet_name:
                break
        for i, (hr, cc) in enumerate(find_blocks(ws)):
            b = parse_loan_block(ws, wsv, hr, cc, ws.title, i)
            if b:
                b["borrower"] = b.get("name") or sheet_name or ws.title
                out.append(b)
    return out


# ───────────────────────── Socios ─────────────────────────
def extract_members():
    wv = openpyxl.load_workbook(SOCIOS, data_only=True)
    members = []
    skip = {"navideño", "préstamos navideños", "spin off", "listado socios y sus aporta"}
    for ws in wv.worksheets:
        if ws.title.strip().lower() in skip:
            continue
        m = re.match(r"^\s*(\d+)?\s*\.?\s*S?\.?\s*(.+)$", ws.title)
        if not m:
            continue
        no = int(m.group(1)) if m.group(1) else None
        if no is None:
            # Número desde la celda «No. 0023» del encabezado del registro
            for row in ws.iter_rows(min_row=1, max_row=8):
                for c in row:
                    mm = re.search(r"No\.\s*0*(\d+)", str(c.value or ""))
                    if mm:
                        no = int(mm.group(1))
            if no is None:
                continue
        # encabezado: fila con FECHA | DEPÓSITOS | RETIROS | CAPITALIZACIÓN | SALDO
        hdr = None
        for row in ws.iter_rows(min_row=1, max_row=15):
            vals = [norm(c.value) for c in row[:6]]
            if vals and vals[0] == "fecha" and any("deposito" in v for v in vals):
                hdr = row[0].row
                break
        if not hdr:
            continue
        full = None
        for row in ws.iter_rows(min_row=1, max_row=hdr):
            if norm(row[0].value).startswith("socio") and row[1].value:
                full = str(row[1].value).strip()
        moves = []
        r = hdr + 1
        while r <= ws.max_row:
            a, b, c, d, e, f = (ws.cell(row=r, column=k).value for k in range(1, 7))
            if norm(b).startswith("periodo") or norm(a).startswith("periodo"):
                break
            dep, ret, cap = num(b) or 0.0, num(c) or 0.0, num(d) or 0.0
            if a is None and dep == 0 and ret == 0 and cap == 0:
                r += 1
                if r - hdr > 400:
                    break
                continue
            date = parse_date(a)
            if date is None:
                # "año 2013", o la fecha escrita en la observación ("Valor capitalizado a septiembre de 2015")
                txt = f"{a or ''} {f or ''}"
                y = re.search(r"(20\d\d)", txt)
                mo = next((v for k, v in MONTHS.items() if k in norm(txt) and len(k) == 3 and k.isalpha()), 6)
                if y:
                    date = dt.date(int(y.group(1)), mo, 28)
                elif moves:
                    date = dt.date.fromisoformat(moves[-1]["date"])
            if dep or ret or cap:
                moves.append({"date": iso(date), "deposit": round(dep, 2), "withdrawal": round(ret, 2), "capitalization": round(cap, 2), "balance": num(e), "note": str(f or "").strip()})
            r += 1
        title_name = m.group(2).strip()
        name = full or title_name
        stop = {"de", "del", "la", "s", "y"}
        tt = {t for t in norm(title_name).split() if len(t) > 2 and t not in stop}
        tn = {t for t in norm(name).split() if len(t) > 2 and t not in stop}
        if full and tt and not (tt & tn):
            name = title_name  # hoja copiada de otra: el nombre interno es de otra persona
        members.append({"no": no, "sheet": ws.title, "name": name, "moves": moves})
    navideno, nav_loans, nav_payments, spin = [], [], [], []
    if "NAVIDEÑO" in wv.sheetnames:
        ws = wv["NAVIDEÑO"]
        for row in ws.iter_rows(min_row=3):
            d, n, amt = row[0].value, row[1].value, num(row[2].value)
            if parse_date(d) and n and amt:
                navideno.append({"date": iso(parse_date(d)), "name": str(n).strip(), "amount": amt, "note": str(row[4].value or "").strip()})
    if "PRÉSTAMOS NAVIDEÑOS" in wv.sheetnames:
        ws = wv["PRÉSTAMOS NAVIDEÑOS"]
        section = "loans"
        for row in ws.iter_rows(min_row=4):
            if norm(row[2].value) == "aporte":
                section = "payments"
                continue
            d, n, amt = row[0].value, row[1].value, num(row[2].value)
            if not (parse_date(d) and n and amt):
                continue
            item = {"date": iso(parse_date(d)), "name": str(n).strip(), "amount": amt, "cost": row[3].value if section == "loans" else None, "note": str(row[4].value or "").strip()}
            (nav_loans if section == "loans" else nav_payments).append(item)
    if "SPIN OFF" in wv.sheetnames:
        ws = wv["SPIN OFF"]
        for row in ws.iter_rows(min_row=4):
            if row[1].value:
                spin.append({"period": str(row[1].value), "capital": num(row[2].value), "interest": num(row[3].value), "final": num(row[4].value)})
    return members, navideno, nav_loans, nav_payments, spin


def extract_simple_list(path, sheet, name_col=2, val_col=3, start=6):
    wv = openpyxl.load_workbook(path, data_only=True)
    ws = wv[sheet]
    out = []
    for row in ws.iter_rows(min_row=start):
        n, v = row[name_col - 1].value, num(row[val_col - 1].value)
        if isinstance(n, str) and v is not None and not norm(n).startswith(("total", "sub total", "saldo")):
            out.append({"name": n.strip(), "amount": v})
    return out


def main():
    loans = extract_loans()
    members, navideno, nav_loans, nav_payments, spin = extract_members()
    data = {
        "generated_at": dt.datetime.now().isoformat(timespec="seconds"),
        "cutoff": "2026-07-06",
        "sources": {k: os.path.basename(v) for k, v in {"prestamos": AMORT, "socios": SOCIOS, "cartera": CARTERA, "ingresos": INGRESOS}.items()},
        "loans": loans,
        "members": members,
        "navideno": navideno,
        "navideno_loans": nav_loans,
        "navideno_payments": nav_payments,
        "spin_off": spin,
        "cartera": {
            "2025-05-08": extract_simple_list(CARTERA, "a 8 mayo 2025"),
            "2026-01-09": extract_simple_list(CARTERA, "A 09-enero, 2026"),
        },
        "ingresos": {
            "2024-01-04..2025-05-08": extract_simple_list(INGRESOS, "Ingresos 2024-mayo-2025", start=5),
            "2025-05-09..2026-01-09": extract_simple_list(INGRESOS, "Desglose INGRESOS MAYO-DIC 2025", start=4),
        },
    }
    os.makedirs(os.path.dirname(OUT) or ".", exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1)
    print(f"préstamos: {len(loans)} bloques · socios: {len(members)} · navideño: {len(navideno)} · → {OUT}")


if __name__ == "__main__":
    main()
