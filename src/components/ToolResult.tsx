import { formatLabel, formatValue } from '../lib/toolText'

interface Props {
  value: unknown
}

type Row = Record<string, unknown>

/** Longer values than this do not fit in a column, so their rows are listed instead. */
const LONGEST_CELL = 40

/** Shows what a tool returned as plain tables, so an answer can be checked against its data. */
export function ToolResult({ value }: Props) {
  if (!isRow(value)) return <p>{formatValue(value)}</p>
  const entries = Object.entries(value).filter(([, v]) => v !== null && !(Array.isArray(v) && v.length === 0))
  const lists = entries.filter((entry): entry is [string, Row[]] => isRowList(entry[1]))
  return (
    <>
      <Facts entries={entries.filter(([, v]) => !isRowList(v))} />
      {lists.map(([key, rows]) =>
        fitsInTable(rows) ? (
          <Table key={key} title={formatLabel(key)} rows={rows} />
        ) : (
          rows.map((row, i) => <Facts key={`${key} ${i}`} entries={Object.entries(row)} />)
        ),
      )}
    </>
  )
}

function Facts({ entries }: { entries: [string, unknown][] }) {
  if (entries.length === 0) return null
  return (
    <dl className="tool-facts">
      {entries.map(([key, value]) => (
        <div key={key}>
          <dt>{formatLabel(key)}</dt>
          <dd>{formatValue(value, key)}</dd>
        </div>
      ))}
    </dl>
  )
}

function Table({ title, rows }: { title: string; rows: Row[] }) {
  const columns = Object.keys(rows[0])
  return (
    <div className="tool-table" tabIndex={0} role="region" aria-label={title}>
      <table>
        <caption>{title}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {formatLabel(column)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {columns.map((column) => (
                <td key={column}>{formatValue(row[column], column)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRowList(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && value.every(isRow)
}

function fitsInTable(rows: Row[]): boolean {
  return rows.every((row) => Object.entries(row).every(([key, v]) => formatValue(v, key).length <= LONGEST_CELL))
}
