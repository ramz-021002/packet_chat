import { writeFileSync } from 'node:fs'
import { buildSampleCapture } from './sampleCapture.ts'

const target = new URL('../public/sample.pcap', import.meta.url)
const capture = buildSampleCapture()
writeFileSync(target, new Uint8Array(capture))
console.log(`Wrote public/sample.pcap (${(capture.byteLength / 1024).toFixed(0)} KB)`)
