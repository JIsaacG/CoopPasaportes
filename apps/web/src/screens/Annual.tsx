import { useEffect, useMemo, useState } from 'react';
import { coopApi, type AnnualReport, type Evolution } from '../api/coop';
import { useAsync } from '../lib/useAsync';
import { formatDate, formatMoney, label, todayIso } from '../lib/format';
import { href } from '../lib/router';
import { Alert, Async, Button, Empty, LinkButton, PageHead, Stat } from '../ui/basic';
import { CompareRow, CompareTable, CsvButton, Diff, MiniBars } from '../ui/Compare';
import { SelectField } from '../ui/Field';
import { Table } from '../ui/Table';
import { Membrete, MembretePie } from '../ui/Logo';
import { SearchBox } from '../ui/ListFilters';
import { matchesText } from '../lib/search';

type Sel = { kind: 'closing'; id: string } | { kind: 'year'; year: number } | { kind: 'open' };
const keyOf = (s: Sel): string => (s.kind === 'closing' ? `c:${s.id}` : s.kind === 'year' ? `y:${s.year}` : 'open');
const parseKey = (k: string): Sel => (k.startsWith('c:') ? { kind: 'closing', id: k.slice(2) } : k.startsWith('y:') ? { kind: 'year', year: Number(k.slice(2)) } : { kind: 'open' });

const SECTIONS = [
  ['resultados', 'Estado de resultados'], ['balance', 'Balance general'], ['cartera', 'Cartera de clientes'], ['ingresos', 'Ingresos por cliente'],
  ['capital', 'Capital por socio'], ['dividendos', 'Dividendos por socio'], ['prestamos', 'Préstamos y socios'], ['evolucion', 'Evolución año a año']] as const;

/** Informe de operaciones automatizado: lo mismo que arma la directiva para cada asamblea, período por período. */
export function Annual({ initial }: { initial?: string }) {
  const closings = useAsync(() => coopApi.closings(), []);
  const evo = useAsync(() => coopApi.evolution(), []);
  const [sel, setSel] = useState<string>(initial ?? '');
  const [who, setWho] = useState('');
  useEffect(() => { if (initial) setSel(initial); }, [initial]);
  useEffect(() => {
    if (!sel && closings.data?.length) setSel(`c:${closings.data[closings.data.length - 1]!.id}`);
  }, [closings.data, sel]);
  const last = closings.data?.[closings.data.length - 1];
  const options = useMemo(() => [
    ...[...(closings.data ?? [])].reverse().map((c) => ({ value: `c:${c.id}`, label: `${c.label}${c.source === 'IMPORTADO' ? ' (informe aprobado)' : ''}` })),
    ...(last && last.end < todayIso() ? [{ value: 'open', label: `Período abierto: del ${formatDate(last.end)} a hoy` }] : []),
    ...[...(evo.data?.years ?? [])].reverse().map((y) => ({ value: `y:${y}`, label: `Año calendario ${y}` }))], [closings.data, evo.data, last]);
  const s = sel ? parseKey(sel) : null;
  const report = useAsync(async () => {
    if (!s) return null;
    if (s.kind === 'closing') return coopApi.annual({ closing_id: s.id });
    if (s.kind === 'year') return coopApi.annual({ year: s.year });
    return coopApi.annual({ start: last?.end ?? todayIso(), end: todayIso() });
  }, [sel]);

  return (
    <>
      <PageHead title="Informe anual" subtitle="El mismo informe de operaciones que presenta la directiva en cada asamblea, calculado por el sistema desde los registros, con las cifras oficiales al lado."
        actions={<><Button icon="print" onClick={() => window.print()}>Imprimir informe</Button><LinkButton href={href('/closings')} icon="percent">Cierres y dividendos</LinkButton></>} />
      <div className="stack">
        <div className="card no-print stack tight">
          <div className="form-grid">
            <SelectField label="¿Qué período quiere ver?" value={sel} onChange={setSel} options={options} placeholder="Cargando períodos…" />
            <SearchBox label="Buscar un socio en las tablas" value={who} onChange={setWho} placeholder="Nombre o número de socio" />
          </div>
          <nav aria-label="Secciones del informe" className="section-nav">
            {SECTIONS.map(([id, t]) => <a key={id} href={`#sec-${id}`} onClick={(e) => { e.preventDefault(); document.getElementById(`sec-${id}`)?.scrollIntoView({ behavior: 'smooth' }); }}>{t}</a>)}
          </nav>
        </div>
        <Async state={report}>
          {(r) => (r ? <ReportBody r={r} evo={evo.data} who={who} /> : <Empty title="Elija un período" />)}
        </Async>
      </div>
    </>
  );
}

function SectionHead({ id, title, children }: { id: string; title: string; children?: React.ReactNode }) {
  return <div className="row between section-head" id={`sec-${id}`}><h2 style={{ margin: 0 }}>{title}</h2>{children && <div className="row no-print">{children}</div>}</div>;
}

function ReportBody({ r, evo, who }: { r: AnnualReport; evo: Evolution | null; who: string }) {
  const res = r.resultados, bal = r.balance, off = res.official, boff = bal.official;
  // El buscador solo achica las tablas socio por socio; los totales de abajo siguen siendo los de todo el período.
  const mine = <T extends { member_code: string }>(rows: T[], name: (x: T) => string) => rows.filter((x) => matchesText(who, name(x), x.member_code));
  const filtered = who.trim() !== '';
  const filterNote = filtered && <Alert tone="info">Solo se muestran los socios que coinciden con «{who.trim()}». Los totales son de todos los socios.</Alert>;
  const basisText = res.base === 'COBRADO' ? 'interés efectivamente cobrado (criterio del informe 2025-2026)' : 'interés causado según la tabla (criterio de los informes 2022-2025)';
  return (
    <div className="stack report">
      <Membrete printOnly level={1} title="Informe de operaciones"
        meta={[['Período', r.period.label], ['Del', formatDate(r.period.start)], ['Al', formatDate(r.period.end)]]} />
      <div className="card stack tight">
        <h2 style={{ margin: 0 }}>{r.period.label}</h2>
        <p style={{ margin: 0 }}>Del {formatDate(r.period.start)} al {formatDate(r.period.end)}.{r.period.official_source ? <> Cifras oficiales tomadas de: <em>{r.period.official_source}</em>.</> : ' Este período no tiene un informe oficial para comparar.'}</p>
        <div className="stats">
          <Stat label="Utilidad del período" value={formatMoney(res.utilidad)} note={`Ingresos por préstamos con base en el ${res.base === 'COBRADO' ? 'interés cobrado' : 'interés causado'}`} tone="ok" />
          <Stat label="Cartera al cierre" value={formatMoney(bal.activos.cartera_regular)} note={`${r.prestamos.vigentes_al_cierre} préstamos vigentes`} />
          <Stat label="Capital de los socios" value={formatMoney(r.composicion.totals.capital_total)} note={`${r.socios.con_saldo_al_cierre} socios con saldo`} />
        </div>
      </div>

      <section className="card stack tight report-section">
        <SectionHead id="resultados" title="Estado de resultados" />
        <CompareTable caption="Estado de resultados">
          <CompareRow label="Intereses de préstamos otorgados" system={res.ingresos_prestamos} official={off ? off.ingresos_prestamos : undefined} />
          <CompareRow label="Intereses del General (préstamos eventuales)" system={res.ingresos_general} official={off ? off.ingresos_general : undefined} />
          {res.otros.filter((o) => !/General/i.test(o.name)).map((o) => <CompareRow key={o.name} label={o.name} system={o.amount} official={off ? off.ingresos_otros : undefined} />)}
          <CompareRow label="Total de ingresos" system={res.total_ingresos} official={off ? off.total_ingresos : undefined} strong />
          {res.gastos.map((g) => <CompareRow key={g.name} label={g.name} system={g.amount} />)}
          <CompareRow label="Total de gastos" system={res.total_gastos} official={off ? off.gastos : undefined} />
          <CompareRow label="Utilidad del período" system={res.utilidad} strong />
          {res.dividendos !== null && <CompareRow label="Dividendos repartidos y capitalizados" system={res.dividendos} official={off ? off.dividendos : undefined} />}
          {res.excedente !== null && <CompareRow label="Excedente después de dividendos" system={res.excedente} official={off ? off.excedente : undefined} />}
        </CompareTable>
        <p className="muted small" style={{ margin: 0 }}>
          Base de los ingresos por préstamos: {basisText}. Las dos mediciones del período: interés causado {formatMoney(res.ingresos_prestamos_causado)} · interés cobrado {formatMoney(res.ingresos_prestamos_cobrado)}.
          Los ingresos del General y de las cuentas en la cooperativa salen del informe de la directiva (no hay detalle por préstamo en el respaldo).
        </p>
      </section>

      <section className="card stack tight report-section">
        <SectionHead id="balance" title={`Balance general resumido al ${formatDate(bal.date)}`} />
        <CompareTable caption="Balance general">
          <CompareRow label={`Efectivo y depósitos en la cooperativa${bal.activos.efectivo_fuente ? ` (${bal.activos.efectivo_fuente})` : ''}`} system={bal.activos.efectivo} official={boff ? boff.efectivo_bancos : undefined} />
          <CompareRow label="Cartera: préstamos regulares" system={bal.activos.cartera_regular} official={boff ? boff.cartera : undefined} />
          <CompareRow label="Cartera: General" system={bal.activos.cartera_general} official={boff ? boff.cartera_general : undefined} />
          <CompareRow label="Total de activos" system={bal.activos.total} strong />
          <CompareRow label="Pasivo: aportaciones de los socios" system={bal.pasivos.ahorro_aportaciones} />
          <CompareRow label="Capital social (aportaciones puras)" system={bal.patrimonio.capital_social} official={boff ? boff.capital_social : undefined} />
          <CompareRow label="Utilidades capitalizadas (dividendos acumulados)" system={bal.patrimonio.utilidades_capitalizadas} />
          <CompareRow label="Otros no identificados (diferencia por conciliar)" system={bal.patrimonio.no_identificados} official={boff ? boff.no_identificados : undefined} />
          <CompareRow label="Total del patrimonio" system={bal.patrimonio.total} official={boff ? boff.patrimonio : undefined} strong />
        </CompareTable>
        {bal.activos.efectivo === null && <Alert tone="info">El efectivo a esa fecha no está en el respaldo; por eso no se puede cerrar el balance. Para el período en curso se usa el saldo de caja y bancos del sistema.</Alert>}
      </section>

      <section className="card stack tight report-section">
        <SectionHead id="cartera" title={`Cartera de clientes al ${formatDate(bal.date)}`}>
          <CsvButton name={`cartera-${bal.date}`} rows={r.cartera.rows.map((x) => ({ codigo: x.member_code, nombre: x.name, tipo: label(x.kind), prestamos: x.loans, saldo: x.balance }))} />
        </SectionHead>
        {filterNote}
        <Table caption="Cartera de clientes" rows={mine(r.cartera.rows, (x) => x.name)} rowKey={(x) => x.member_id} emptyTitle="No había préstamos vigentes"
          columns={[
            { key: 'n', header: 'No.', render: (_x, i) => i + 1 },
            { key: 'name', header: 'Nombre del cliente', render: (x) => <a href={href(`/members/${x.member_id}?tab=creditos`)}>{x.name}</a>, footer: 'Total colocado en préstamos' },
            { key: 'kind', header: 'Tipo', render: (x) => label(x.kind) },
            { key: 'loans', header: 'Préstamos', numeric: true, render: (x) => x.loans },
            { key: 'bal', header: 'Saldo de préstamo', numeric: true, render: (x) => formatMoney(x.balance), footer: <strong>{formatMoney(r.cartera.total)}</strong> }]} />
        {r.cartera.official_total && <p style={{ margin: 0 }}>Cartera en el informe oficial: <strong>{formatMoney(r.cartera.official_total)}</strong> · diferencia <Diff system={r.cartera.total} official={r.cartera.official_total} />. El detalle cliente por cliente está en «Importación y conciliación».</p>}
      </section>

      <section className="card stack tight report-section">
        <SectionHead id="ingresos" title="Ingresos por cliente en el período">
          <CsvButton name={`ingresos-${r.period.start}-${r.period.end}`} rows={r.ingresos_por_cliente.rows.map((x) => ({ codigo: x.member_code, nombre: x.name, interes_causado: x.accrued, interes_cobrado: x.collected }))} />
        </SectionHead>
        {filterNote}
        <Table caption="Ingresos por cliente" rows={mine(r.ingresos_por_cliente.rows, (x) => x.name)} rowKey={(x) => x.member_id} emptyTitle="Sin ingresos por préstamos en el período"
          columns={[
            { key: 'n', header: 'No.', render: (_x, i) => i + 1 },
            { key: 'name', header: 'Nombre del cliente', render: (x) => x.name, footer: 'Total' },
            { key: 'acc', header: 'Interés causado', numeric: true, render: (x) => formatMoney(x.accrued), footer: formatMoney(r.ingresos_por_cliente.total_accrued) },
            { key: 'col', header: 'Interés cobrado', numeric: true, render: (x) => <strong>{formatMoney(x.collected)}</strong>, footer: <strong>{formatMoney(r.ingresos_por_cliente.total_collected)}</strong> }]} />
      </section>

      <section className="card stack tight report-section">
        <SectionHead id="capital" title="Composición del capital por socio">
          <CsvButton name={`capital-${bal.date}`} rows={r.composicion.rows.map((x) => ({ codigo: x.member_code, nombre: x.name, aportes_puros_acumulados: x.aportes_puros_acumulados, capital_al_inicio: x.capital_inicio, aportes_del_periodo: x.aportes_periodo, retiros_del_periodo: x.retiros_periodo, dividendos_del_periodo: x.dividendos_periodo, capital_total: x.capital_total, ahorro_aportaciones: x.aportaciones }))} />
        </SectionHead>
        {filterNote}
        <Table caption="Capital por socio" rows={mine(r.composicion.rows, (x) => x.name)} rowKey={(x) => x.member_id} stackOnMobile={false}
          columns={[
            { key: 'c', header: 'No.', render: (x) => x.member_code },
            { key: 'n', header: 'Socio', render: (x) => <a href={href(`/members/${x.member_id}?tab=ahorro`)}>{x.name}</a>, footer: 'Totales' },
            { key: 'p', header: 'Aportes puros acumulados', numeric: true, render: (x) => formatMoney(x.aportes_puros_acumulados), footer: formatMoney(r.composicion.totals.aportes_puros) },
            { key: 'a', header: 'Aportes del período', numeric: true, render: (x) => formatMoney(x.aportes_periodo), footer: formatMoney(r.composicion.totals.aportes_periodo) },
            { key: 'd', header: 'Dividendos del período', numeric: true, render: (x) => formatMoney(x.dividendos_periodo), footer: formatMoney(r.composicion.totals.dividendos_periodo) },
            { key: 't', header: 'Capital total al cierre', numeric: true, render: (x) => <strong>{formatMoney(x.capital_total)}</strong>, footer: <strong>{formatMoney(r.composicion.totals.capital_total)}</strong> }]} />
      </section>

      <section className="card stack tight report-section">
        <SectionHead id="dividendos" title="Dividendos por socio">
          {r.dividendos && <CsvButton name={`dividendos-${bal.date}`} rows={r.dividendos.rows.map((x) => ({ codigo: x.member_code, nombre: x.member_name, saldo_inicial: x.opening, aportes: x.deposits, teorico: x.theoretical, ajustado_sistema: x.adjusted, calculado_por_la_directiva: x.official ?? '' }))} />}
        </SectionHead>
        {!r.dividendos ? <Alert tone="info">Este período no tiene un cierre. Para calcular y repartir dividendos use «Cierres y dividendos».</Alert> : (
          <>
            <p style={{ margin: 0 }}>Cada aporte gana 1.25 % mensual por día (tasa ÷ 30 × días hasta el cierre); luego todo se ajusta a la utilidad real con el factor <strong>{r.dividendos.factor}</strong>. Repartido: <strong>{formatMoney(r.dividendos.distributed)}</strong>.</p>
            {filterNote}
            <Table caption="Dividendos por socio" rows={mine(r.dividendos.rows, (x) => x.member_name)} rowKey={(x) => x.member_id} stackOnMobile={false}
              columns={[
                { key: 'c', header: 'No.', render: (x) => x.member_code },
                { key: 'n', header: 'Socio', render: (x) => x.member_name },
                { key: 't', header: 'Teórico', numeric: true, render: (x) => formatMoney(x.theoretical) },
                { key: 'a', header: 'Sistema (ajustado)', numeric: true, render: (x) => <strong>{formatMoney(x.adjusted)}</strong> },
                { key: 'o', header: 'Directiva', numeric: true, render: (x) => (x.official == null ? '—' : formatMoney(x.official)) },
                { key: 'd', header: 'Diferencia', numeric: true, render: (x) => (x.official == null ? '—' : <Diff system={x.adjusted} official={x.official} />) }]} />
          </>
        )}
      </section>

      <section className="card stack tight report-section">
        <SectionHead id="prestamos" title="Préstamos y socios del período" />
        <div className="stats">
          <Stat label="Préstamos otorgados" value={String(r.prestamos.otorgados)} note={`${formatMoney(r.prestamos.monto_otorgado)}${r.prestamos.official_otorgados ? ` · informe oficial: ${r.prestamos.official_otorgados}` : ''}`} />
          <Stat label="Refinanciamientos" value={String(r.prestamos.refinanciamientos)} note="Préstamos que cancelaron otros" />
          <Stat label="Socios con saldo" value={String(r.socios.con_saldo_al_cierre)} note={`${r.socios.nuevos} nuevos · ${r.socios.retirados_en_el_periodo} retirados${r.socios.official ? ` · oficial: ${r.socios.official}` : ''}`} />
        </div>
        {r.prestamos.por_producto.length > 0 && (
          <ul style={{ margin: 0 }}>{r.prestamos.por_producto.map((p) => <li key={p.code}>{label(p.code)}: {p.n} préstamo(s) por {formatMoney(p.amount)}</li>)}</ul>
        )}
      </section>

      <section className="card stack tight report-section">
        <SectionHead id="evolucion" title="Evolución año a año" />
        {evo ? <EvolutionView evo={evo} /> : <Empty title="Cargando la evolución…" />}
      </section>
      <MembretePie printOnly />
    </div>
  );
}

function EvolutionView({ evo }: { evo: Evolution }) {
  const pts = evo.points.filter((p) => p.source !== 'IMPORTADO' || p.official);
  const short = (l: string) => l.replace(/^Período\s*/i, '').replace(/\s*\(.*\)$/, '');
  const series = (k: 'cartera' | 'capital_social' | 'patrimonio' | 'ingresos_prestamos' | 'dividendos') => pts.map((p) => ({ label: short(p.label).slice(-9), value: p.system[k], official: p.official?.[k] ?? null }));
  return (
    <div className="stack">
      <div className="grid cols-2">
        <MiniBars title="Cartera de préstamos al cierre" points={series('cartera')} />
        <MiniBars title="Capital social (aportaciones)" points={series('capital_social')} />
        <MiniBars title="Dividendos repartidos" points={series('dividendos')} />
        <MiniBars title="Ingresos por intereses de préstamos" points={series('ingresos_prestamos')} />
      </div>
      <Table caption="Evolución por período" rows={pts} rowKey={(p) => p.closing_id} stackOnMobile={false}
        columns={[
          { key: 'l', header: 'Período', render: (p) => <a href={href(`/annual?closing=${p.closing_id}`)}>{short(p.label)}</a> },
          { key: 's', header: 'Socios', numeric: true, render: (p) => `${p.system.socios ?? '—'}${p.official?.socios ? ` (${p.official.socios})` : ''}` },
          { key: 'c', header: 'Capital social', numeric: true, render: (p) => <>{formatMoney(p.system.capital_social)}<br /><Diff system={p.system.capital_social} official={p.official?.capital_social} /></> },
          { key: 'k', header: 'Cartera', numeric: true, render: (p) => <>{formatMoney(p.system.cartera)}<br /><Diff system={p.system.cartera} official={p.official?.cartera} /></> },
          { key: 'i', header: 'Ingresos préstamos', numeric: true, render: (p) => <>{formatMoney(p.system.ingresos_prestamos)}<br /><Diff system={p.system.ingresos_prestamos} official={p.official?.ingresos_prestamos} /></> },
          { key: 'd', header: 'Dividendos', numeric: true, render: (p) => formatMoney(p.system.dividendos) }]} />
      {evo.income_history.length > 0 && (
        <details>
          <summary><strong>Ingresos anuales desde 2014 (según los informes)</strong></summary>
          <ul>{evo.income_history.map((h) => <li key={h.label}>{h.label}: {formatMoney(h.amount)}</li>)}</ul>
        </details>
      )}
      <p className="muted small" style={{ margin: 0 }}>Debajo de cada cifra del sistema va su diferencia con el informe oficial. Los períodos anteriores a 2022 tienen pocos registros detallados en el respaldo.</p>
    </div>
  );
}
