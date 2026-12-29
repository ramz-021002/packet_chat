/** Turns a field name such as "bytesOut" into "Bytes out". */
export function formatLabel(key: string): string {
  if (key === 'ip') return 'IP'
  const words = splitWords(key)
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** Turns any value from a tool into short text. Ports are names, not amounts, so they get no commas. */
export function formatValue(value: unknown, key = ''): string {
  if (value === null || value === undefined) return 'none'
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  if (typeof value === 'number') return /^port$|Ports$/.test(key) ? String(value) : value.toLocaleString('en-US')
  if (Array.isArray(value)) return value.length > 0 ? value.map((item) => formatValue(item, key)).join(', ') : 'none'
  if (typeof value === 'object') {
    return Object.entries(value)
      .map(([k, v]) => (k === 'ip' || k === 'size' ? formatValue(v, k) : `${splitWords(k)} ${formatValue(v, k)}`))
      .join(' ')
  }
  const text = String(value)
  return /^[a-z]+([A-Z][a-z]+)+$/.test(text) ? splitWords(text) : text
}

/** Describes the arguments of a tool call, such as "sort bytes out, limit 3". */
export function formatArguments(input: unknown): string {
  if (typeof input !== 'object' || input === null) return ''
  return Object.entries(input)
    .filter(([, value]) => value !== null && value !== '')
    .map(([key, value]) => `${splitWords(key)} ${formatValue(value, key)}`)
    .join(', ')
}

/** Whether an answer gives any number or address, which must then come from a lookup. */
export function statesNumbers(text: string): boolean {
  return /\b\d/.test(text)
}

function splitWords(name: string): string {
  return name.replace(/([A-Z])/g, (letter) => ` ${letter.toLowerCase()}`)
}
