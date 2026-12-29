import { describe, expect, it } from 'vitest'
import { formatArguments, formatLabel, formatValue, statesNumbers } from '../../src/client/chat/toolText'

describe('tool result text', () => {
  it('writes labels in plain words', () => {
    expect(formatLabel('bytesOut')).toBe('Bytes out')
    expect(formatLabel('ip')).toBe('IP')
  })

  it('keeps ports exact and groups amounts', () => {
    expect(formatValue(8443, 'port')).toBe('8443')
    expect(formatValue([8443, 80], 'busiestPorts')).toBe('8443, 80')
    expect(formatValue(6000000, 'bytes')).toBe('6,000,000')
  })

  it('handles nested, empty and missing values', () => {
    expect(formatValue({ ip: '10.0.0.1', size: '5.72 MB' })).toBe('10.0.0.1 5.72 MB')
    expect(formatValue([])).toBe('none')
    expect(formatValue(null)).toBe('none')
  })

  it('leaves addresses and rule names alone', () => {
    expect(formatValue('10.0.0.66')).toBe('10.0.0.66')
    expect(formatValue('Port Scan')).toBe('Port Scan')
  })

  it('describes tool arguments and skips unused ones', () => {
    expect(formatArguments({ sort: 'bytesOut', scope: null, limit: 3 })).toBe('sort bytes out, limit 3')
  })
})

describe('statesNumbers', () => {
  it('spots answers that give facts, and not ones that only name IPv4', () => {
    expect(statesNumbers('10.0.0.66 contacted 40 ports')).toBe(true)
    expect(statesNumbers('It sent 5 MB')).toBe(true)
    expect(statesNumbers('Payloads are not available. Only IPv4 is parsed.')).toBe(false)
  })
})
