const SPREADSHEET_FORMULA_PREFIX = /^(?:[=+\-@\t\r]|\s+[=+\-@])/;

export function escapeCsvCell(value: unknown): string {
  let text = value == null ? "" : String(value);

  if (typeof value === "string" && SPREADSHEET_FORMULA_PREFIX.test(text)) {
    text = `'${text}`;
  }

  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
