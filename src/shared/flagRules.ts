export type FlagSeverity = 'high' | 'medium' | 'low'

/** Plain-language explanation of what each rule means and why it matters. */
export const RULE_DESCRIPTIONS: Record<string, string> = {
  'TCP Null Scan':
    'A TCP packet with no flags set. Port scanners (e.g. nmap -sN) use this to probe for open ports while evading some firewalls and logging.',
  'TCP FIN Scan':
    'A TCP packet with only the FIN flag set. A stealth scan technique that can slip past stateless packet filters.',
  'TCP Xmas Scan':
    'FIN, PSH and URG set together, so the packet is "lit up like a Christmas tree". A stealth port-scan technique.',
  'Invalid TCP Flags':
    'SYN and RST set simultaneously, an impossible combination in a normal TCP exchange. Indicates crafted or malicious packets.',
  'IP Fragment':
    'A fragmented IP packet. Fragmentation can be abused to split an attack across packets and evade inspection systems that do not reassemble.',
  'Oversized ICMP':
    'An unusually large ICMP packet. Can indicate an ICMP tunnel used to smuggle data, or an ICMP flood.',
  'Oversized DNS':
    'A DNS packet larger than typical. Often a sign of DNS tunneling: encoding data inside DNS queries to exfiltrate it over port 53.',
  'Suspicious Port':
    'Traffic on a port associated with malware, remote-access trojans, or insecure cleartext protocols.',
  'Suspicious Port Usage':
    'A host communicated on a port linked to known malware, backdoors, or insecure protocols.',
  'Port Scan':
    'One host contacted many different ports on a single target. This is classic port-scanning behaviour used to enumerate open services.',
  'Host Sweep':
    'One host probed the same port across many internal hosts. This is used to find a specific service across a local network. Fan-out to public servers (e.g. normal web browsing) is excluded to avoid false positives.',
  'High Outbound Volume':
    'A host sent far more data than it received. A large outbound/inbound asymmetry can indicate data exfiltration.',
}

// Ports associated with known malware/RATs
export const RISKY_PORTS = new Map<number, { desc: string; severity: FlagSeverity }>([
  [4444,  { desc: 'Metasploit default shell', severity: 'high' }],
  [6667,  { desc: 'IRC/botnet C2', severity: 'high' }],
  [6668,  { desc: 'IRC/botnet C2', severity: 'high' }],
  [6669,  { desc: 'IRC/botnet C2', severity: 'high' }],
  [31337, { desc: 'Back Orifice', severity: 'high' }],
  [12345, { desc: 'NetBus trojan', severity: 'high' }],
  [12346, { desc: 'NetBus trojan', severity: 'high' }],
  [27374, { desc: 'Sub7 trojan', severity: 'high' }],
  [54321, { desc: 'Back Orifice 2K', severity: 'high' }],
  [1337,  { desc: 'Common backdoor port', severity: 'medium' }],
  [23,    { desc: 'Telnet (cleartext)', severity: 'low' }],
])
