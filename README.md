# Packet Chat

[![CI](https://github.com/ramz-021002/packet_chat/actions/workflows/ci.yml/badge.svg)](https://github.com/ramz-021002/packet_chat/actions/workflows/ci.yml)

Open a packet capture in your browser and ask questions about it in plain language. The capture file never leaves your machine.

Live demo: **[packet-chat.7wwbf8m9w9.workers.dev](https://packet-chat.7wwbf8m9w9.workers.dev)**. Choose **Try a sample**, then ask a question.

![The capture page with the chat panel beside it, showing an answer about a port scan](docs/screenshot.jpg)

The screenshot shows the live app, with an answer from Llama 3.3 70B.

## Assignment requirements

| Requirement | How it is met | Where |
| --- | --- | --- |
| LLM | Llama 3.3 70B (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) through a Workers AI binding | [src/server/agent.ts](src/server/agent.ts) |
| Workflow or coordination | A Worker, one Durable Object agent per session, and one shared Durable Object for usage limits | [src/server/index.ts](src/server/index.ts), [src/server/agent.ts](src/server/agent.ts), [src/server/usageLimiter.ts](src/server/usageLimiter.ts) |
| User input by chat | A chat panel in the React app | [src/client/chat/ChatPanel.tsx](src/client/chat/ChatPanel.tsx) |
| Memory or state | The capture digest and the chat history, in the Durable Object's SQLite database | [src/server/captureStore.ts](src/server/captureStore.ts) |

The threat model is in [SECURITY.md](SECURITY.md).

## Run it locally

You need Node 22.19 or newer.

```bash
npm ci
npm run dev:mock
```

Open the address it prints and click **Try a sample**. This mode needs no Cloudflare account. Everything is real except the model, which is replaced by a small script that knows a few questions.

To get generated answers without Cloudflare, use a model on your own computer. This needs [Ollama](https://ollama.com) and a model that supports tools. Set `LOCAL_MODEL` to use another model, or `LOCAL_MODEL_URL` for another server with an OpenAI-style API.

```bash
ollama pull gemma4:12b
npm run dev:local
```

To use Llama, log in to Cloudflare first. Workers AI has no local version, so these questions count against your account's allowance even in development. The dev server stops at 2,000 Neurons a day.

```bash
npx wrangler login
npm run dev
```

Checks:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

`npm run make-sample` rebuilds the sample capture. It is synthetic: normal web and DNS traffic, a port scan, and one large upload.

## Deploy it

```bash
npx wrangler login
npm run deploy
```

One deploy publishes the page, the Worker and both Durable Objects. No API keys or secrets are needed.

### Automatic checks and deploys

[GitHub Actions](.github/workflows/ci.yml) runs lint, type check, tests and build on every push and pull request.

Cloudflare is connected to this repository and deploys every push to `main`. Its build command runs the checks again, so a failing commit is not deployed:

```bash
npm run lint && npm test && npm run build
```

To set this up for your own copy, open the Worker in the Cloudflare dashboard, go to **Settings > Build**, connect the repository and use that build command. Leave preview builds off, because each preview would count its usage limits separately.

## How it works

```text
Browser                                   Cloudflare
-------                                   ----------
.pcap file
  -> parse, build graph, raise flags
  -> buildDigest (no payloads)
        |
        |  loadCapture(digest)            Worker: checks origin and session name
        +-------------------------------->  -> PacketAgent (Durable Object, one per session)
        |                                        checks every message
  Chat panel <--- streamed answer --------       SQLite: digest and chat history
                                                 tools: read-only queries on the digest
                                                 Workers AI: Llama 3.3 70B
                                             -> UsageLimiter (Durable Object, one for the app)
```

1. The browser parses the file and builds a [digest](src/shared/digest.ts): the busiest hosts, flows and ports, the flags, and a timeline.
2. The digest goes to the session's Durable Object, which validates it and stores it in SQLite. A Durable Object is a small server with its own private database. Each session gets its own.
3. For each question, the model gets a short overview of the capture, with one line of evidence per flag, and [seven read-only tools](src/server/tools.ts). Every answer starts with a lookup. If the model skips it, the app [throws that text away and runs one](src/server/requireLookup.ts).
4. Under each answer, **Based on** opens the rows the tools returned. Addresses in an answer are links to the graph, and any address that is not in the capture is marked.

The page does not contact the server until you open a capture.

## Privacy

**Stays in your browser:** the capture file, its name, and all packet contents.

**Sent to the server:** IP addresses, ports, protocols, packet and byte counts, times, flags, and the questions you type. Questions and the matching digest rows go to Workers AI to produce an answer.

**Kept:** the digest and chat stay in your session until you click **Delete my data**, or for 30 days after you last used it.

**Other services:** clicking a host in the graph or the host list sends a public IP address to a lookup service (ipapi.co, ipwho.is or ipinfo.io). Clicking an address in a chat answer does not. Fonts load from Google Fonts.

## Limits

- Classic `.pcap` files with Ethernet and IPv4 only. No pcapng and no IPv6.
- Large captures are summarized: the top 100 hosts, 200 flows and 50 ports, plus every flagged host up to a cap. The agent can say what was left out.
- Flags are simple rules. They point to things worth checking and are not proof of an attack.
- The model can still be wrong, so check important answers against the tool results shown with them.
- The app is sized for the Workers free plan and stops itself before the plan does. When a limit is reached, chat pauses until midnight UTC and the rest of the page keeps working.

| Daily limit | Everyone | One visitor | Free plan |
| --- | --- | --- | --- |
| Neurons | 7,000, roughly 35 questions | 2,000, roughly 10 questions | 10,000 |
| Database rows written | 70,000 | 15,000 | 100,000 |
| Connections | 4,000 | 300 | 100,000 requests |

The Neuron limits are in [wrangler.jsonc](wrangler.jsonc) and the others are in [src/server/limits.ts](src/server/limits.ts). The question counts are estimates.

## Project layout

| Folder | What it holds |
| --- | --- |
| [src/client](src/client) | The React page: `capture` parses and draws the file, `chat` is the chat panel |
| [src/server](src/server) | The Worker, the session agent, its tools and the usage limits |
| [src/shared](src/shared) | The digest schema, flag rules and formats that both sides use |
| [dev](dev) | The offline Worker with a scripted or local model |
| [scripts](scripts) | The generator for the sample capture |
| [test](test) | `unit` runs in Node, `worker` runs in the Workers runtime |
| [tsconfig](tsconfig) | TypeScript settings for each part, on top of one shared `base.json` |

## Credit

The parser, graph and flag rules come from my earlier project, [packet-sniffer](https://github.com/ramz-021002/packet-sniffer).
