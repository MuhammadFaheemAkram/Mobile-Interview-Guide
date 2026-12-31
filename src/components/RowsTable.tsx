/** @jsxRuntime automatic */
// The build renders this file too, outside the app: see plugins/pages.tsx.
import type { Rows, Table } from '../content/exercises';

/** Rows the way psql would list them, with nulls that can't be taken for text. */
export function RowsTable({ rows: { columns, rows }, types }: { rows: Rows; types?: string[] }) {
  return (
    <div className="rows-table">
      <table>
        <thead>
          <tr>
            {columns.map((name, index) => (
              <th key={index} scope="col">
                {name}
                {types?.[index] && <span>{types[index]}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, at) => (
            <tr key={at}>
              {row.map((cell, index) => (
                <td key={index}>{cell === null ? <i>null</i> : cell === '' ? <i>empty text</i> : cell}</td>
              ))}
            </tr>
          ))}
          {!rows.length && (
            <tr>
              <td colSpan={columns.length}>
                <i>no rows</i>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** `price numeric(8,2) not null` has the type `numeric(8,2)`. */
const typesOf = ({ definition }: Table) =>
  definition.split(/,(?![^(]*\))/).map((column) =>
    column
      .trim()
      .replace(/^\S+\s+/, '')
      .replace(/\s+(primary key|not null|null|unique|references|default|check|generated)\b.*$/i, ''),
  );

export function TableOfRows({ table }: { table: Table }) {
  return (
    <figure className="mt-5">
      <figcaption className="font-mono text-[0.9375rem] font-semibold text-slate-900 dark:text-slate-100">{table.name}</figcaption>
      <RowsTable rows={table} types={typesOf(table)} />
    </figure>
  );
}
