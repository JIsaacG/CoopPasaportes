import { useEffect, useState } from 'react';
import type { Closing, ClosingInput, ClosingRow } from '@coopasaportes/contracts';
import { coopApi, type ClosingPreview } from '../api/coop';
import { useAsync } from '../lib/useAsync';
import { useSubmit } from '../lib/useSubmit';
import { formatDate, formatMoney, label, parseDecimalInput, todayIso } from '../lib/format';
import { href, navigate } from '../lib/router';
import { useAuth } from '../auth';
import { Alert, Async, BackLink, Badge, Button, ErrorBox, LinkButton, Loading, PageHead, Stat } from '../ui/basic';
import { ChoiceGroup } from '../ui/ChoiceGroup';
import { ConfirmSentence } from '../ui/ConfirmSentence';
import { CsvButton, Diff } from '../ui/Compare';
import { TextField } from '../ui/Field';
import { Modal } from '../ui/Modal';
import { Table } from '../ui/Table';
import { useToast } from '../ui/Toast';
import { ChipFilter, FilterSummary, ListTools, SearchBox } from '../ui/ListFilters';
import { matchesText } from '../lib/search';

/** Lista de cierres de período (históricos y del sistema) y acceso al cierre del período abierto. */
export function Closings({ id }: { id?: string }) {
  if (id === 'new') return <NewClosing />;
  if (id) return <ClosingDetail id={id} />;
  return <ClosingList />;
}

function ClosingList() {
  const { can } = useAuth();
  const q = useAsync(() => coopApi.closings(), []);
  const [text, setText] = useState('');
  const [source, setSource] = useState('todos');
  return (
    <>
      <PageHead title="Cierres y dividendos" subtitle="Cada período termina con un cierre: se calcula la utilidad, se reparte entre los socios según sus aportes (1.25 % mensual por día) y se capitaliza en su cuenta."
        actions={can('settings.write') ? <LinkButton href={href('/closings/new')} variant="primary" icon="plus">Calcular el cierre del período abierto</LinkButton> : undefined} />
      <Async state={q}>
        {(list) => {
          const sources = [...new Set(list.map((c) => c.source))];
          // El año se escribe tal cual («2023») y se busca en las fechas de inicio y fin.
          const found = list.filter((c) => matchesText(text, c.label, c.start, c.end, label(c.source)));
          const rows = found.filter((c) => source === 'todos' || c.source === source);
          return (
          <div className="stack">
            <Alert tone="info" title="Cómo leer esta lista">
              Los cierres marcados «Importado del respaldo» son los que aprobó la asamblea. El sistema volvió a calcular cada uno con los registros de cuenta y lo compara con lo que calculó la directiva a mano.
            </Alert>
            <ListTools>
              <SearchBox label="Buscar un período" value={text} onChange={setText} placeholder="Por ejemplo: 2023" />
              {sources.length > 1 && <ChipFilter label="Origen del cierre" value={source} onChange={setSource} options={[['todos', 'Todos'], ...sources.map((x) => [x, label(x)] as const)]}
                count={(id) => found.filter((c) => id === 'todos' || c.source === id).length} />}
            </ListTools>
            <FilterSummary shown={rows.length} total={list.length} active={text.trim() !== '' || source !== 'todos'} onClear={() => { setText(''); setSource('todos'); }} />
            {rows.length === 0 && <Alert tone="info">Ningún cierre coincide. Pruebe con otro año u otra opción.</Alert>}
            <div className="pick-list">
              {[...rows].reverse().map((c) => (
                <a key={c.id} className="item-card" href={href(`/closings/${c.id}`)}>
                  <span className="ic-main">
                    <span className="ic-title">{c.label}</span>
                    <span className="ic-sub">Del {formatDate(c.start)} al {formatDate(c.end)} · {c.members} socios · repartido {formatMoney(c.distributed)}{c.factor !== '1' && c.factor !== '0' ? ` · factor de ajuste ${Number(c.factor).toFixed(4)}` : ''}</span>
                  </span>
                  <span className="ic-side"><Badge tone={c.source === 'IMPORTADO' ? 'info' : 'ok'}>{label(c.source)}</Badge></span>
                </a>
              ))}
            </div>
          </div>
          );
        }}
      </Async>
    </>
  );
}

function rowsCsv(c: { rows: ClosingRow[] }) {
  return c.rows.map((r) => ({ codigo: r.member_code, socio: r.member_name, saldo_inicial: r.opening, aportes: r.deposits, retiros: r.withdrawals, dividendo_teorico: r.theoretical, dividendo_ajustado: r.adjusted, calculado_por_la_directiva: r.official ?? '' }));
}

/** Tabla socio por socio; cada fila abre el cálculo día a día. */
function DividendTable({ c, compare }: { c: { rows: ClosingRow[] }; compare: boolean }) {
  const [open, setOpen] = useState<ClosingRow | null>(null);
  const [text, setText] = useState('');
  const [diff, setDiff] = useState<'todos' | 'distintos'>('todos');
  // «Distintos»: más de 2 % (o L 1) de diferencia con lo que calculó la directiva, el mismo umbral de «Coinciden con la directiva».
  const differs = (r: ClosingRow) => r.official != null && Number(r.theoretical) > 0 && Math.abs(Number(r.adjusted) - Number(r.official)) > Math.max(1, Number(r.official) * 0.02);
  const found = c.rows.filter((r) => matchesText(text, r.member_name, r.member_code));
  const rows = diff === 'distintos' ? found.filter(differs) : found;
  return (
    <>
      <ListTools>
        <SearchBox label="Buscar un socio" value={text} onChange={setText} placeholder="Nombre o número de socio" />
        {compare && <ChipFilter label="Mostrar socios" value={diff} onChange={setDiff} options={[['todos', 'Todos'], ['distintos', 'Con diferencia']]} count={(id) => (id === 'todos' ? found.length : found.filter(differs).length)} />}
      </ListTools>
      <FilterSummary shown={rows.length} total={c.rows.length} active={text.trim() !== '' || diff !== 'todos'} onClear={() => { setText(''); setDiff('todos'); }} />
      <Table caption="Dividendos por socio" rows={rows} emptyTitle="Ningún socio coincide" rowKey={(r) => r.member_id} stackOnMobile={false} onRowClick={(r) => setOpen(r)}
        columns={[
          { key: 'c', header: 'No.', render: (r) => r.member_code },
          { key: 'n', header: 'Socio', render: (r) => r.member_name },
          { key: 'o', header: 'Saldo al inicio', numeric: true, render: (r) => formatMoney(r.opening) },
          { key: 'd', header: 'Aportes', numeric: true, render: (r) => formatMoney(r.deposits) },
          { key: 't', header: 'Teórico', numeric: true, render: (r) => formatMoney(r.theoretical) },
          { key: 'a', header: 'Dividendo', numeric: true, render: (r) => <strong>{formatMoney(r.adjusted)}</strong> },
          ...(compare ? [
            { key: 'off', header: 'Directiva', numeric: true, render: (r: ClosingRow) => (r.official == null ? '—' : formatMoney(r.official)) },
            { key: 'dif', header: 'Diferencia', numeric: true, render: (r: ClosingRow) => (r.official == null ? '—' : <Diff system={r.adjusted} official={r.official} />) }] : [])]} />
      <p className="muted small" style={{ margin: 0 }}>Toque un socio para ver el cálculo día a día.</p>
      {open && (
        <Modal title={`Cálculo del dividendo de ${open.member_name}`} onClose={() => setOpen(null)} wide footer={<Button onClick={() => setOpen(null)}>Cerrar</Button>}>
          {open.detail.length === 0 ? <Alert tone="info">Este período se repartió con el método anterior (proporcional al aporte); solo existe la cifra oficial.</Alert> : (
            <Table caption="Detalle del cálculo" rows={open.detail} rowKey={(d, i) => `${d.date}-${i}`} stackOnMobile={false}
              columns={[
                { key: 'f', header: 'Desde', render: (d) => formatDate(d.date) },
                { key: 'l', header: 'Concepto', render: (d) => d.label, footer: 'Teórico' },
                { key: 'm', header: 'Monto', numeric: true, render: (d) => formatMoney(d.amount) },
                { key: 'd', header: 'Días', numeric: true, render: (d) => d.days },
                { key: 'i', header: 'Interés (1.25 % ÷ 30 × días)', numeric: true, render: (d) => formatMoney(d.interest), footer: <strong>{formatMoney(open.theoretical)}</strong> }]} />
          )}
          <p style={{ marginBottom: 0 }}>Después del ajuste a la utilidad real: <strong>{formatMoney(open.adjusted)}</strong>{open.official != null && <> · la directiva calculó <strong>{formatMoney(open.official)}</strong></>}.</p>
        </Modal>
      )}
    </>
  );
}

function ClosingDetail({ id }: { id: string }) {
  const q = useAsync(() => coopApi.closingGet(id), [id]);
  return (
    <Async state={q}>
      {(c: Closing) => {
        const compare = c.rows.some((r) => r.official != null);
        const comparable = c.rows.filter((r) => r.official != null && Number(r.theoretical) > 0);
        const close = comparable.filter((r) => Math.abs(Number(r.adjusted) - Number(r.official)) <= Math.max(1, Number(r.official) * 0.02)).length;
        return (
          <>
            <BackLink href={href('/closings')}>Todos los cierres</BackLink>
            <PageHead title={c.label} subtitle={`Del ${formatDate(c.start)} al ${formatDate(c.end)} · ${label(c.source)}`}
              actions={<><LinkButton href={href(`/annual?closing=${c.id}`)} icon="chart">Ver el informe de este período</LinkButton><CsvButton name={`dividendos-${c.end}`} rows={rowsCsv(c)} /></>} />
            <div className="stack">
              <div className="stats">
                <Stat label="Utilidad repartida" value={formatMoney(c.distributed)} note={c.official?.dividendos ? `Informe oficial: ${formatMoney(c.official.dividendos)}` : `Utilidad del período ${formatMoney(c.utility)}`} tone="ok" />
                <Stat label="Factor de ajuste" value={Number(c.factor).toFixed(4)} note={`Teórico total ${formatMoney(c.theoretical_total)}`} />
                {compare && comparable.length > 0 && <Stat label="Coinciden con la directiva" value={`${close} de ${comparable.length}`} note="Socios a menos del 2 % de diferencia" />}
              </div>
              {c.source === 'IMPORTADO' && compare && comparable.length === 0 && <Alert tone="info">Período repartido con el método anterior (proporcional al aporte de 2013). Se muestran las cifras oficiales.</Alert>}
              {c.source === 'IMPORTADO' && comparable.length > 0 && (
                <Alert tone="info" title="Por qué hay pequeñas diferencias">
                  La directiva contó los días a mano (por ejemplo, 245 o 318 días según el período), redondeó algunos centavos y en 2022-2023 contó por meses completos. El sistema cuenta días de calendario y redondea cada renglón; el ajuste a la utilidad reparte exactamente lo mismo en total.
                </Alert>
              )}
              <div className="card stack tight">
                <h2 style={{ margin: 0 }}>Utilidad del período</h2>
                <div className="summary-line"><span>Intereses de préstamos ({label(c.income.basis ?? 'COBRADO')})</span><strong>{formatMoney(c.income.loans)}</strong></div>
                {c.income.loans_accrued && <div className="summary-line"><span className="muted">Interés causado · interés cobrado</span><span className="muted">{formatMoney(c.income.loans_accrued)} · {formatMoney(c.income.loans_collected)}</span></div>}
                {c.income.surpluses && <div className="summary-line"><span>Sobrantes de pago (centavos de más al cancelar préstamos)</span><strong>{formatMoney(c.income.surpluses)}</strong></div>}
                {c.income.other.map((o) => <div key={o.name} className="summary-line"><span>{o.name}</span><strong>{formatMoney(o.amount)}</strong></div>)}
                {c.expenses.map((e) => <div key={e.name} className="summary-line"><span>Menos: {e.name}</span><strong>{formatMoney(e.amount)}</strong></div>)}
                <div className="summary-line total"><span>Utilidad repartida entre los socios</span><span>{formatMoney(c.distributed)}</span></div>
                {c.source === 'IMPORTADO' && <p className="muted small" style={{ margin: 0 }}>En los cierres históricos se reparte exactamente lo que la directiva capitalizó, para comparar socio por socio.</p>}
              </div>
              <DividendTable c={c} compare={compare} />
            </div>
          </>
        );
      }}
    </Async>
  );
}

interface Extra { name: string; amount: string }

function NewClosing() {
  const toast = useToast();
  const sug = useAsync(() => coopApi.closingSuggest(), []);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState(todayIso());
  const [labelText, setLabel] = useState('');
  const [basis, setBasis] = useState<'COBRADO' | 'CAUSADO'>('COBRADO');
  const [other, setOther] = useState<Extra[]>([{ name: 'General (préstamos eventuales)', amount: '' }, { name: 'Intereses de las cuentas en la Cooperativa Arsenault', amount: '' }]);
  const [expenses, setExpenses] = useState<Extra[]>([{ name: 'Gastos del período', amount: '' }]);
  const [preview, setPreview] = useState<ClosingPreview | null>(null);
  const [confirm, setConfirm] = useState(false);
  const pre = useSubmit();
  const save = useSubmit();
  useEffect(() => {
    if (sug.data && !start) { setStart(sug.data.start); setLabel(`Período ${formatDate(sug.data.start)} – ${formatDate(sug.data.end)}`); }
  }, [sug.data, start]);
  const clean = (xs: Extra[]) => xs.filter((x) => x.name.trim().length >= 2 && parseDecimalInput(x.amount)).map((x) => ({ name: x.name.trim(), amount: parseDecimalInput(x.amount) as string }));
  const input: ClosingInput = { start, end, label: labelText.trim() || 'Cierre', income_basis: basis, other_income: clean(other), expenses: clean(expenses) };

  async function calc() {
    setPreview(null);
    const r = await pre.run(() => coopApi.closingPreview(input));
    if (r) setPreview(r);
  }
  const extraEditor = (title: string, xs: Extra[], set: (v: Extra[]) => void) => (
    <fieldset className="stack tight">
      <legend><strong>{title}</strong></legend>
      {xs.map((x, i) => (
        <div key={i} className="row" style={{ alignItems: 'flex-end' }}>
          <TextField label="Concepto" value={x.name} onChange={(v) => set(xs.map((y, j) => (j === i ? { ...y, name: v } : y)))} />
          <TextField label="Monto" prefix="L" inputMode="decimal" value={x.amount} onChange={(v) => set(xs.map((y, j) => (j === i ? { ...y, amount: v } : y)))} />
        </div>
      ))}
      <div><Button size="sm" icon="plus" onClick={() => set([...xs, { name: '', amount: '' }])}>Agregar otro</Button></div>
    </fieldset>
  );

  return (
    <>
      <BackLink href={href('/closings')}>Todos los cierres</BackLink>
      <PageHead title="Cierre del período abierto" subtitle="Calcule primero; nada se guarda hasta que confirme. Al confirmar, el dividendo de cada socio se suma a su cuenta." />
      {sug.loading ? <Loading /> : (
        <div className="stack">
          {sug.data?.previous && <Alert tone="info">El último cierre fue «{sug.data.previous.label}», hasta el {formatDate(sug.data.previous.end)}. Este período empieza ahí.</Alert>}
          <div className="card stack">
            <div className="grid cols-3">
              <TextField label="Inicio (último cierre)" type="date" value={start} onChange={setStart} />
              <TextField label="Fecha de cierre" type="date" value={end} max={todayIso()} onChange={setEnd} />
              <TextField label="Nombre del período" value={labelText} onChange={setLabel} />
            </div>
            <ChoiceGroup label="¿Con qué base se calcula la utilidad de los préstamos?" value={basis} onChange={(v) => setBasis(v as 'COBRADO' | 'CAUSADO')}
              options={[
                { value: 'COBRADO', label: 'Interés cobrado', sub: 'Solo lo que de verdad se pagó (informe 2025-2026)' },
                { value: 'CAUSADO', label: 'Interés causado', sub: 'El de cada cuota vencida, aunque se haya sumado al saldo (informes 2022-2025)' }]} />
            {extraEditor('Otros ingresos que el sistema no conoce', other, setOther)}
            {extraEditor('Gastos del período', expenses, setExpenses)}
            <div><Button variant="primary" size="lg" icon="chart" busy={pre.pending} onClick={() => void calc()}>Calcular el reparto</Button></div>
            {pre.error && <ErrorBox error={pre.error} />}
          </div>
          {preview && (
            <div className="stack">
              <div className="stats">
                <Stat label="Utilidad a repartir" value={formatMoney(preview.utility)} note={`Préstamos ${formatMoney(preview.income.loans)} + otros − gastos`} tone="ok" />
                <Stat label="Suma teórica (1.25 % mensual)" value={formatMoney(preview.theoretical_total)} note={`Factor de ajuste ${Number(preview.factor).toFixed(4)}`} />
                <Stat label="Excedente" value={formatMoney(preview.surplus)} note="Lo que queda sin repartir" />
              </div>
              <div className="row"><CsvButton name={`cierre-${end}`} rows={rowsCsv(preview)} /><Button variant="success" size="lg" icon="check" onClick={() => { save.reset(); setConfirm(true); }}>Confirmar el cierre</Button></div>
              <DividendTable c={preview} compare={false} />
            </div>
          )}
        </div>
      )}
      {confirm && preview && (
        <Modal title="Confirmar el cierre" onClose={() => setConfirm(false)} busy={save.pending}
          footer={<><Button onClick={() => setConfirm(false)} disabled={save.pending}>Atrás</Button>
            <Button variant="success" busy={save.pending} onClick={async () => { const r = await save.run((k) => coopApi.closingConfirm(input, k)); if (r) { toast.push('ok', 'El cierre quedó confirmado y los dividendos capitalizados.'); navigate(`/closings/${r.id}`); } }}>Sí, confirmar</Button></>}>
          <div className="stack">
            <ConfirmSentence extra="No se puede deshacer desde la pantalla. El próximo período empezará en esta fecha de cierre.">
              Va a repartir {formatMoney(preview.distributed)} entre {preview.rows.filter((r) => Number(r.adjusted) > 0).length} socios, al {formatDate(end)}.
            </ConfirmSentence>
            {save.error && <ErrorBox error={save.error} />}
          </div>
        </Modal>
      )}
    </>
  );
}
