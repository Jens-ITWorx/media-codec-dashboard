import type { ReactNode } from "react";

import "./regiekamer.css";

export type DataColumn<Row> = { align?: "start" | "end"; header: string; key: string; render: (row: Row) => ReactNode; width?: string };
export type DataGroup<Row> = { key: string; rows: Row[]; title?: ReactNode };
/** Extra attributes for the select control of a row: its name, its description, its place in the tab order and data attributes. */
export type DataSelectProps = { "aria-describedby"?: string; "aria-label"?: string; tabIndex?: number } & { [attribute: `data-${string}`]: string };

const cellClass = (base: string, align: "start" | "end" | undefined): string => (align === "end" ? `${base} ds-rows__cell--end` : base);

/**
 * Hairline table with optional group headings and a selectable first cell.
 * Renders nothing when there are no rows: the caller shows the empty state,
 * so an empty list never looks like a table with only headers.
 */
export function DataRows<Row>({ caption, columns, groups, onSelect, rowKey, selectProps, selectedKey }: {
  caption: string;
  columns: DataColumn<Row>[];
  groups: DataGroup<Row>[];
  onSelect?: (row: Row) => void;
  rowKey: (row: Row) => string;
  selectProps?: (row: Row) => DataSelectProps;
  selectedKey?: string | null;
}) {
  const filled = groups.filter((group) => group.rows.length > 0);
  if (filled.length === 0) return null;
  return (
    <table className="ds-rows">
      <caption className="ds-visually-hidden">{caption}</caption>
      <thead>
        <tr>
          {columns.map((column) => (
            <th className={cellClass("ds-rows__head", column.align)} key={column.key} scope="col" style={column.width ? { width: column.width } : undefined}>{column.header}</th>
          ))}
        </tr>
      </thead>
      {filled.map((group) => (
        <tbody key={group.key}>
          {group.title ? (
            <tr className="ds-rows__group"><th colSpan={columns.length} scope="rowgroup">{group.title}</th></tr>
          ) : null}
          {group.rows.map((row) => {
            const key = rowKey(row);
            const selected = onSelect !== undefined && key === selectedKey;
            return (
              <tr className={selected ? "ds-rows__row ds-rows__row--selected" : "ds-rows__row"} key={key}>
                {columns.map((column, index) => (
                  <td className={cellClass("ds-rows__cell", column.align)} key={column.key}>
                    {onSelect && index === 0
                      ? <button {...selectProps?.(row)} aria-pressed={selected} className="ds-rows__select" onClick={() => onSelect(row)} type="button">{column.render(row)}</button>
                      : column.render(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      ))}
    </table>
  );
}
