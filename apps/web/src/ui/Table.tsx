import type { ReactNode } from 'react';
import { Empty } from './basic';

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T, index: number) => ReactNode;
  numeric?: boolean;
  footer?: ReactNode;
}
interface TableProps<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T, index: number) => string;
  caption?: string;
  onRowClick?: (row: T) => void;
  /** Clase extra de una fila (p. ej. «pending-proof»: comprobante pendiente de subsanar). */
  rowClassName?: (row: T) => string | undefined;
  emptyTitle?: string;
  emptyHint?: ReactNode;
  stackOnMobile?: boolean;
  /** Clase extra de la tabla (p. ej. «compact»). */
  className?: string;
}
/** Tabla accesible; en móvil se apila (data-label) cuando stackOnMobile. */
export function Table<T>({ columns, rows, rowKey, caption, onRowClick, rowClassName, emptyTitle = 'Sin registros', emptyHint, stackOnMobile = true, className }: TableProps<T>) {
  if (rows.length === 0) return <div className="table-wrap"><Empty title={emptyTitle}>{emptyHint}</Empty></div>;
  const hasFooter = columns.some((c) => c.footer !== undefined);
  return (
    <div className="table-wrap" tabIndex={0} role="region" aria-label={caption ?? 'Tabla de datos'}>
      <table className={[stackOnMobile ? 'stack-sm' : '', className ?? ''].join(' ').trim() || undefined}>
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead><tr>{columns.map((c) => <th key={c.key} scope="col" className={c.numeric ? 'num' : ''}>{c.header}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={rowKey(r, i)} className={[onRowClick ? 'clickable' : '', rowClassName?.(r) ?? ''].join(' ').trim() || undefined} onClick={onRowClick ? () => onRowClick(r) : undefined}>
              {columns.map((c) => <td key={c.key} data-label={c.header} className={c.numeric ? 'num' : ''}>{c.render(r, i)}</td>)}
            </tr>
          ))}
        </tbody>
        {hasFooter && <tfoot><tr>{columns.map((c) => <td key={c.key} className={c.numeric ? 'num' : ''}>{c.footer ?? ''}</td>)}</tr></tfoot>}
      </table>
    </div>
  );
}
