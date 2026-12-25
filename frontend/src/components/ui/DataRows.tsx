import { Fragment, type ReactNode } from "react";

import "./ui.css";

export type DataColumn<Row> = { align?: "start" | "end"; header: string; key: string; render: (row: Row) => ReactNode; width?: string };
export type DataGroup<Row> = { key: string; rows: Row[]; title?: ReactNode };
/** Extra attributes for the select control of a row: its name, its description, its place in the tab order and data attributes. */
export type DataSelectProps = { "aria-controls"?: string; "aria-describedby"?: string; "aria-expanded"?: boolean; "aria-label"?: string; tabIndex?: number } & { [attribute: `data-${string}`]: string };
/** Content that opens in place under one row, over the full width of the table. */
export type DataDetail = { rowKey: string; content: ReactNode };

const cellClass = (base: string, align: "start" | "end" | undefined): string => (align === "end" ? `${base} ds-rows__cell--end` : base);

/** Controls inside a row that keep their own click; a click anywhere else in an opening row goes to its first button. */
const OWN_CLICK = "a, button, input, select, textarea, summary, label, [role='button']";

/**
 * Hairline table with optional group headings and a selectable first cell.
 * Renders nothing when there are no rows: the caller shows the empty state,
 * so an empty list never looks like a table with only headers.
 * `rowOpens`: the rows open details (Rust, spec 8b). The whole row is clickable, as its first button, and the
 * chosen row (`selectedKey`) carries `aria-selected="true"`, which also shows its `.ds-reveal-row` details.
 * `detail`: content that opens in place in its own table row directly under the row with that key.
 */
export function DataRows<Row>({ caption, columns, detail, groups, onSelect, rowKey, rowOpens = false, selectProps, selectedKey }: {
  caption: string;
  columns: DataColumn<Row>[];
  detail?: DataDetail | null;
  groups: DataGroup<Row>[];
  onSelect?: (row: Row) => void;
  rowKey: (row: Row) => string;
  rowOpens?: boolean;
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
            const selected = (onSelect !== undefined || rowOpens) && key === selectedKey;
            return (
              <Fragment key={key}>
              <tr
                aria-selected={rowOpens ? selected : undefined}
                className={selected ? "ds-rows__row ds-rows__row--selected" : "ds-rows__row"}
                data-row-opens={rowOpens ? "" : undefined}
                onClick={rowOpens ? (event) => {
                  if (event.target instanceof Element && event.target.closest(OWN_CLICK)) return;
                  event.currentTarget.querySelector<HTMLElement>("button")?.click();
                } : undefined}
              >
                {columns.map((column, index) => (
                  <td className={cellClass("ds-rows__cell", column.align)} key={column.key}>
                    {onSelect && index === 0
                      ? <button {...selectProps?.(row)} aria-pressed={selected} className="ds-rows__select" onClick={() => onSelect(row)} type="button">{column.render(row)}</button>
                      : column.render(row)}
                  </td>
                ))}
              </tr>
              {detail && detail.rowKey === key ? (
                <tr className="ds-rows__detail"><td className="ds-rows__detail-cell" colSpan={columns.length}>{detail.content}</td></tr>
              ) : null}
              </Fragment>
            );
          })}
        </tbody>
      ))}
    </table>
  );
}
