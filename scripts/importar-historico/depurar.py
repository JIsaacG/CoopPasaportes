"""Depura los préstamos extraídos y los concilia con la cartera oficial de la directiva.

Uso:
    python -I -X utf8 scripts/importar-historico/depurar.py .import/historico.json .import/depurado.json

Reglas (todas quedan registradas en cada préstamo, campo `decisions`):
  R1  Una fila cuenta en la fecha en que se pagó (si la fecha anotada es razonable); si no hay fecha, en su vencimiento.
  R2  Solo se toman filas hasta la fecha de corte del respaldo; un préstamo se cierra cuando su saldo llega a cero.
  R3  Bloques idénticos (mismo monto y misma fecha de otorgamiento): se conserva el que tiene más pagos registrados.
  R4  Un préstamo que sigue con saldo cuando el mismo deudor recibe otro préstamo, y que ya no recibe pagos después,
      se da por cancelado con el préstamo nuevo (refinanciamiento) en la fecha del nuevo otorgamiento.
  R5  Excepciones revisadas a mano (EXCLUIR), por ejemplo simulaciones que no son préstamos otorgados.
"""
import datetime as dt
import json
import re
import sys
import unicodedata
from collections import defaultdict

SRC, OUT = sys.argv[1], sys.argv[2]
data = json.load(open(SRC, encoding="utf-8"))
CUTOFF = data["cutoff"]

# Bloques que no son préstamos otorgados (revisados a mano contra la cartera oficial).
EXCLUIR = {
    ("ELIZABETH POSADAS CRUZ", 1): "Simulación de L. 220,000 (archivo «muestra a elizabeth»); no figura en la cartera.",
    ("Heydi Hernández", 3): "Simulación de refinanciamiento por L. 250,000; no figura en la cartera.",
    ("NELY OCHOA", 3): "Copia de la tabla del préstamo de L. 40,000 con otro plazo.",
}


def norm(s):
    s = unicodedata.normalize("NFKD", str(s or "")).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"[^a-z ]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def d(s):
    return dt.date.fromisoformat(s)


def effective(row, prev):
    """R1: fecha en que la fila surte efecto: la del pago si es coherente (no antes de la fila anterior ni muy tarde)."""
    if row["paid"] and row["paid"] > 0 and row["paid_date"]:
        pd_ = d(row["paid_date"])
        if (prev is None or row["paid_date"] >= prev) and -75 <= (pd_ - d(row["due"])).days <= 90:
            return row["paid_date"]
    return max(row["due"], prev) if prev else row["due"]


def r2(x):
    return None if x is None else round(x + 0.0, 2)


curated = []
for l in data["loans"]:
    key = (l["sheet"], l["block"])
    item = {k: l.get(k) for k in ("sheet", "block", "title", "borrower", "principal", "rate", "term", "cuota", "disbursed", "first_due")}
    item["decisions"] = list(l.get("warnings", []))
    if l.get("error"):
        item.update(excluded=True, exclude_reason="La tabla no tiene fechas legibles; queda para revisión manual.")
        curated.append(item)
        continue
    if key in EXCLUIR:
        item.update(excluded=True, exclude_reason=EXCLUIR[key])
        curated.append(item)
        continue
    lines = []
    closed_at = None
    prev = l["disbursed"]
    for row in l["rows"]:
        eff = effective(row, prev)
        prev = eff
        if eff > CUTOFF and row["due"] > CUTOFF:
            break
        if eff > CUTOFF:
            break
        if row["balance"] is None:
            continue
        if row["interest"] is None:
            # fila de liquidación sin interés anotado: todo el pago fue a capital
            row = {**row, "interest": 0.0}
        lines.append({
            "n": row["n"], "due": row["due"], "date": eff, "paid": r2(row["paid"] or 0.0), "interest": r2(row["interest"]),
            "capital": r2(row["capital"] if row["capital"] is not None else (row["paid"] or 0) - row["interest"]),
            "balance": r2(max(row["balance"], 0.0)) if row["balance"] > -1 else r2(row["balance"]),
            "paid_date": row["paid_date"], "note": row["note"],
        })
        if row["balance"] <= 0.05:
            closed_at = eff
            break
    item.update(excluded=False, lines=lines, closed_at=closed_at, close_reason="Pagado" if closed_at else None)
    if any("refinanc" in norm(x["note"]) for x in lines[-1:]) and closed_at:
        item["close_reason"] = "Liquidado con refinanciamiento"
    curated.append(item)

# R3: bloques idénticos
groups = defaultdict(list)
for it in curated:
    if not it["excluded"]:
        groups[(it["sheet"], round(it["principal"]), it["disbursed"])].append(it)
for g in groups.values():
    if len(g) > 1:
        g.sort(key=lambda it: (sum(1 for x in it["lines"] if x["paid"] > 0 and x["paid_date"]), len(it["lines"])), reverse=True)
        for dup in g[1:]:
            dup.update(excluded=True, exclude_reason=f"Duplicado de la tabla del bloque {g[0]['block']} (mismo monto y fecha).")

# R4: préstamos abandonados por refinanciamiento
by_sheet = defaultdict(list)
for it in curated:
    if not it["excluded"]:
        by_sheet[it["sheet"]].append(it)
for sheet, items in by_sheet.items():
    items.sort(key=lambda it: (it["disbursed"], it["block"]))
    for i, a in enumerate(items):
        if a["closed_at"]:
            continue
        for b in items[i + 1:]:
            if b["disbursed"] <= a["disbursed"]:
                continue
            later_payments = [x for x in a["lines"] if x["date"] > b["disbursed"] and x["paid"] > 0]
            if later_payments:
                continue
            keep = [x for x in a["lines"] if x["date"] <= b["disbursed"]]
            a["lines"] = keep
            a["closed_at"] = b["disbursed"]
            a["close_reason"] = "Saldo trasladado al préstamo siguiente (refinanciamiento)"
            a["transferred_balance"] = keep[-1]["balance"] if keep else a["principal"]
            a["refinanced_into"] = [b["sheet"], b["block"]]
            a["decisions"].append(f"R4: cancelado con el préstamo del {b['disbursed']}")
            break


def balance_at(it, date):
    if it["excluded"] or it["disbursed"] > date:
        return 0.0
    if it["closed_at"] and it["closed_at"] <= date:
        return 0.0
    bal = it["principal"]
    for x in it["lines"]:
        if x["date"] > date:
            break
        bal = x["balance"]
    return max(bal, 0.0)


# Nombres de la cartera que no se parecen al nombre de la hoja de amortización.
ALIAS = {
    "maura francisca almendarez": "Maura F Hernández A",
    "melissa cruz zuniga": "Melisa Cruz-Salon",
    "nora celeste ordonez torres": "NORA ORDOÑEZ",
    "jorge albero martinez cerrato": "JORGE MARTÍNEZ C",
    "waldina xiomara sabillon bustillo": "WALDINA X SABILLON B",
}


def tokens(s):
    return set(t for t in norm(s).split() if len(t) > 2 and t not in {"ta", "lic", "master"})


def match(name, candidates):
    if norm(name) in ALIAS and ALIAS[norm(name)] in candidates:
        return ALIAS[norm(name)]
    best, score = None, 0
    nt = tokens(name)
    for c in candidates:
        sc = len(nt & tokens(c))
        if sc > score:
            best, score = c, sc
    return best if score >= 2 or (score == 1 and len(nt) <= 2) else None


# Conciliación contra la cartera oficial
sheets = sorted(by_sheet)
recon = {}
for date, lst in data["cartera"].items():
    rows = []
    used = set()
    for c in lst:
        # el nombre de la hoja suele coincidir mejor con el nombre completo que con el abreviado de la cartera
        s = match(c["name"], [s for s in sheets if s not in used]) or match(c["name"], sheets)
        used.add(s)
        sys_bal = round(sum(balance_at(it, date) for it in by_sheet.get(s, [])), 2) if s else 0.0
        diff = round(sys_bal - c["amount"], 2)
        why = None
        if abs(diff) >= 1 and s:
            hits = [(it, x) for it in by_sheet[s] for x in it["lines"] if abs(x["balance"] - c["amount"]) < 1]
            if hits:
                it, x = hits[-1]
                later = [y for y in it["lines"] if y["date"] > x["date"] and y["date"] <= date]
                pagos = [y for y in later if y["paid"] > 0]
                if later and not pagos:
                    why = f"El informe no sumó el interés de {len(later)} mes(es) sin pago (se capitaliza en el sistema)."
                elif pagos:
                    why = f"El informe muestra el saldo al {x['date']}; hay {len(pagos)} pago(s) anotados después con fecha anterior al corte."
                else:
                    why = f"Coincide con el saldo de la cuota {x['n']} ({x['date']})."
        rows.append({"name": c["name"], "sheet": s, "official": round(c["amount"], 2), "system": sys_bal, "diff": diff, "explanation": why})
    extra = []
    for s in sheets:
        if s in used:
            continue
        b = round(sum(balance_at(it, date) for it in by_sheet[s]), 2)
        if b > 1:
            extra.append({"sheet": s, "system": b})
    recon[date] = {"rows": rows, "not_in_official": extra,
                   "official_total": round(sum(r["official"] for r in rows), 2),
                   "system_total": round(sum(r["system"] for r in rows) + sum(e["system"] for e in extra), 2)}

out = {**data, "loans_curated": curated, "reconciliation": recon}
out.pop("loans", None)
json.dump(out, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)

for date, rc in recon.items():
    ok = sum(1 for r in rc["rows"] if abs(r["diff"]) < 1)
    print(f"\n== Cartera al {date}: {ok}/{len(rc['rows'])} clientes cuadran · oficial {rc['official_total']:,.2f} · sistema {rc['system_total']:,.2f}")
    for r in rc["rows"]:
        if abs(r["diff"]) >= 1:
            print(f"   {r['name'][:30]:30} hoja={str(r['sheet'])[:22]:22} of={r['official']:>11,.2f} sis={r['system']:>11,.2f} dif={r['diff']:>10,.2f} {r['explanation'] or ''}")
    for e in rc["not_in_official"]:
        print(f"   (no está en la cartera oficial) {e['sheet']}: {e['system']:,.2f}")
print("\nexcluidos:", [(it["sheet"], it["block"], it["exclude_reason"][:50]) for it in curated if it["excluded"]])
