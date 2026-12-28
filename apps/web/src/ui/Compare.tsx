import type { ReactNode } from 'react';
import { downloadFile, formatMoney, toCsv } from '../lib/format';
import { Button } from './basic';

const num = (v: string | number | null | undefined): number | null => (v === null || v === undefined || v === '' ? null : Number(v));

/** Diferencia entre lo que calcula el sistema y la cifra oficial, en palabras y con color + texto (nunca solo color). */
export function Diff({ system, official, money = true }: { system: string | number | null | undefined; official: string | number | null | undefined; money?: boolean }) {
  const s = num(system), o = num(official);
  if (s === null || o === null) return <span className="muted">—</span>;
  const d = s - o;
  const pct = o !== 0 ? (d / Math.abs(o)) * 100 : 0;
  const close = Math.abs(d) < 1 || Math.abs(pct) < 0.5;
  const tone = close ? 'ok' : Math.abs(pct) <= 3 ? 'warn' : 'danger';
  const txt = money ? formatMoney(d.toFixed(2)) : String(Math.round(d));
  return <span className={`diff ${tone}`} title={`Sistema − oficial = ${txt}`}>{close ? 'Igual' : `${d > 0 ? '+' : ''}${txt.replace('L ', 'L ')} (${pct > 0 ? '+' : ''}${pct.toFixed(1)} %)`}</span>;
}

/** Fila «concepto · sistema · oficial · diferencia». */
export function CompareRow({ label, system, official, strong, money = true }: { label: ReactNode; system: string | number | null | undefined; official?: string | number | null | undefined; strong?: boolean; money?: boolean }) {
  const show = (v: string | number | null | undefined) => (v === null || v === undefined ? '—' : money ? formatMoney(String(v)) : String(v));
  return (
    <tr className={strong ? 'strong' : undefined}>
      <th scope="row">{label}</th>
      <td className="num">{show(system)}</td>
      <td className="num">{official === undefined ? '' : show(official)}</td>
      <td className="num">{official === undefined ? '' : <Diff system={system} official={official} money={money} />}</td>
    </tr>
  );
}

export function CompareTable({ caption, children, officialLabel = 'Informe oficial' }: { caption: string; children: ReactNode; officialLabel?: string }) {
  return (
    <div className="table-wrap" role="region" aria-label={caption} tabIndex={0}>
      <table className="compare">
        <caption className="sr-only">{caption}</caption>
        <thead><tr><th scope="col">Concepto</th><th scope="col" className="num">Sistema</th><th scope="col" className="num">{officialLabel}</th><th scope="col" className="num">Diferencia</th></tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** Botón para bajar una tabla a Excel (CSV con protección contra fórmulas). */
export function CsvButton({ name, rows, columns }: { name: string; rows: Record<string, unknown>[]; columns?: string[] }) {
  return <Button size="sm" icon="download" onClick={() => downloadFile(`${name}.csv`, toCsv(rows, columns))} disabled={rows.length === 0}>Bajar a Excel (CSV)</Button>;
}

/**
 * Barras de una sola medida a lo largo de los períodos (un gráfico por medida: escalas distintas nunca comparten eje).
 * Cada barra tiene su ayuda emergente; el valor del último período va escrito.
 */
export function MiniBars({ title, points, money = true }: { title: string; points: { label: string; value: string | number | null; official?: string | number | null }[]; money?: boolean }) {
  const vals = points.map((p) => num(p.value) ?? 0);
  const max = Math.max(1, ...vals, ...points.map((p) => num(p.official) ?? 0));
  const w = 320, h = 150, pad = 22, gap = 8;
  const bw = Math.max(8, (w - pad * 2 - gap * (points.length - 1)) / Math.max(1, points.length));
  const fmt = (v: number) => (money ? formatMoney(v.toFixed(2)) : String(v));
  const last = points[points.length - 1];
  return (
    <figure className="mini-bars card">
      <figcaption><strong>{title}</strong>{last && <span className="muted"> · último: {fmt(num(last.value) ?? 0)}</span>}</figcaption>
      <svg viewBox={`0 0 ${w} ${h + 34}`} role="img" aria-label={`${title}: ${points.map((p) => `${p.label} ${fmt(num(p.value) ?? 0)}`).join('; ')}`}>
        <line x1={pad} x2={w - pad} y1={h} y2={h} className="axis" />
        {points.map((p, i) => {
          const v = num(p.value) ?? 0;
          const bh = Math.max(2, (v / max) * (h - 12));
          const x = pad + i * (bw + gap);
          const o = num(p.official);
          return (
            <g key={p.label} className="bar-g">
              <title>{`${p.label}\nSistema: ${fmt(v)}${o !== null ? `\nInforme oficial: ${fmt(o)}` : ''}`}</title>
              <rect x={x - 2} y={0} width={bw + 4} height={h} className="hit" />
              <path d={`M${x},${h} V${h - bh + 4} q0,-4 4,-4 h${bw - 8} q4,0 4,4 V${h} Z`} className="bar" />
              {o !== null && <line x1={x - 2} x2={x + bw + 2} y1={h - (o / max) * (h - 12)} y2={h - (o / max) * (h - 12)} className="official-tick" />}
              <text x={x + bw / 2} y={h + 14} textAnchor="middle" className="tick-label">{p.label.length > 9 ? p.label.slice(0, 9) : p.label}</text>
            </g>
          );
        })}
      </svg>
      {points.some((p) => num(p.official) !== null) && <p className="muted small" style={{ margin: 0 }}>La raya horizontal sobre cada barra marca la cifra del informe oficial.</p>}
    </figure>
  );
}
