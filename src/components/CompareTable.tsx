/** @jsxRuntime automatic */
// The build renders this file too, outside the app: see plugins/pages.tsx.
import { COMPARED, type ComparisonParts } from '../content/compare';
import { InlineCode } from './ui';

/**
 * One aspect per row, one platform per column. On a phone or tablet each row becomes a card that lists
 * the four platforms under it, because five columns don't fit there. Also used for the ready-made pages.
 */
export function CompareTable({ rows }: { rows: ComparisonParts['rows'] }) {
  return (
    <table className="compare" role="table">
      <thead role="rowgroup">
        <tr role="row">
          <td role="cell" />
          {COMPARED.map(([id, name]) => (
            <th key={id} scope="col" role="columnheader">
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map(({ label, cells }) => (
          <tr key={label} role="row">
            <th scope="row" role="rowheader">
              {label}
            </th>
            {COMPARED.map(([id, name], index) => (
              <td key={id} role="cell">
                <span className="compare__name" aria-hidden="true">
                  {name}
                </span>
                <span>
                  <InlineCode text={cells[index] ?? ''} />
                </span>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
