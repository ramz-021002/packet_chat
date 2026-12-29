# Security

## What is protected

- **The capture.** The file and packet contents never leave the browser. The digest that does leave still shows internal addresses and who talked to whom, so it is treated as private.
- **The conversation**, for the same reason.
- **The AI allowance.** It is shared by every visitor and could cost money on a paid plan.

There are no accounts. A session's name is a random UUID kept in the browser, and knowing it is what gives access.

## Threats

### 1. Prompt injection

*A crafted capture, or a crafted message, tries to steer the model.*

What is done:

- The digest has no free-text fields. It holds IP addresses, numbers, and labels from fixed lists, and the schema rejects anything else. File names and packet contents, where an attacker could write instructions, are never sent. ([digest.ts](src/shared/digest.ts))
- The tools can only read, and only from the session's own database. A model that is fully taken over can still do nothing but write text. ([tools.ts](src/server/tools.ts))
- The server keeps the chat history. It accepts only the newest question as plain text, so a client cannot insert fake assistant messages or tool results. ([chatGuard.ts](src/server/chatGuard.ts))
- Answers are drawn as plain React elements. Links, images and HTML stay as text, so an answer cannot load a tracking image or run a script. ([parseAnswer.ts](src/client/chat/parseAnswer.ts))
- Every answer starts from a lookup. If the model skips it, its text is dropped before the user sees it and a real lookup runs. This does not stop a model from misreading a result. ([requireLookup.ts](src/server/requireLookup.ts))
- The page shows the tool results behind each answer and marks addresses that are not in the capture.

What remains: users can talk the model out of its instructions in their own session, and the model can be wrong without any attack. Neither gives access to anyone else's data.

### 2. Cross-session access

*Someone reads or changes another person's session.*

What is done:

- Each session is its own Durable Object with its own database. No query spans sessions.
- Session names must be valid UUIDs, which are too random to guess. The usage limiter cannot be reached from the internet.
- WebSocket connections must have an `Origin` that matches the site exactly, so another website cannot open one from a visitor's browser. The one HTTP route, which returns the transcript, refuses cross-site requests and is never cached. ([index.ts](src/server/index.ts))
- Clients can call three methods: load, status and clear. Everything else is refused.
- Request logging is off, because the session name is part of the address.

What remains: anyone who gets the UUID, for example from a shared computer, can read that session. "Delete my data" and the 30-day expiry, which erases the whole database, limit how long that matters. An `Origin` check stops other websites, not scripts run outside a browser, which can set any header. Those still need the UUID.

### 3. Resource abuse

*Someone uses up the AI allowance or fills the storage.*

What is done:

- Questions are limited to 2,000 characters, answers to 500 tokens per step and 5 steps. Digests are limited to 256 KB, and history to 100 messages.
- Each session can ask 6 questions, load 10 captures and send 40 messages of any kind a minute. A connection that sends more is closed.
- One shared Durable Object holds the daily limits for each visitor and for everyone. It charges an estimate before the model runs and corrects it afterwards, so questions sent at the same moment cannot slip past. A model call that was not charged first does not run. ([usageLimiter.ts](src/server/usageLimiter.ts))
- The same object limits database writes and connections. On the free plan, too many writes would stop every Durable Object on the account, so each action is charged for the rows it writes, and a test compares the charge with the real count.
- New connections are limited to 20 a minute for each visitor. The page itself does not connect until a capture is opened.

What remains:

- Someone with many addresses can use up the shared daily limit. Chat then stops for everyone until midnight UTC. The cost is capped, but the availability is not protected. Turnstile or accounts would be the next step.
- People behind one address share a visitor limit.
- Questions already running when the limit is reached can go slightly over it. The limit sits well below the free allowance to leave room.
- Refused requests still count towards the account's 100,000 Worker requests a day, and connections kept open by constant traffic use its Durable Object time. A determined attacker could use those up. On the free plan that means downtime until midnight UTC, not a bill.

### 4. Data exposure

*Private data leaks through the page, the logs or another service.*

What is done:

- The digest is built from a fixed list of fields, and a test checks that packet contents never appear in it.
- Digests, questions and answers are not logged. Model requests pass through Cloudflare's AI Gateway, which stores prompts by default, so each request turns that off and a test checks it. ([model.ts](src/server/model.ts)) Model errors are logged by type only, and visitors see a general message.
- Visitor addresses and session names are stored for the limits only as a hash with a random salt. The salt and the counts are deleted when the next day's first request arrives.
- A Content Security Policy allows only this site's scripts, and connections only to this site and the three IP lookup services. ([public/_headers](public/_headers))
- The app has no secrets. Workers AI is reached through a binding, not a key.
- GitHub holds no deploy token. Cloudflare keeps its own and deploys only `main`, and the GitHub checks can only read the code. Actions are pinned to a commit. ([ci.yml](.github/workflows/ci.yml))

What remains:

- Clicking a public host sends its address to a third-party lookup service. The README says so. Google Fonts sees that the page was opened.
- Cloudflare processes and stores the digest and the chat.
- The policy allows `connect-src` to three outside hosts. A script that got past `script-src` could send data to them.

## Input checks

| Input | Check | Tests |
| --- | --- | --- |
| Digest | Size, then a strict zod schema | [agent.test.ts](test/worker/agent.test.ts), [digest.test.ts](test/unit/digest.test.ts) |
| Chat message | Frame type, size, zod schema, then rebuilt from the checked parts | [chatGuard.test.ts](test/worker/chatGuard.test.ts) |
| Tool arguments from the model | zod schema for each tool, at most 10 rows | [tools.test.ts](test/worker/tools.test.ts) |
| SQL values | Always bound as parameters | [tools.test.ts](test/worker/tools.test.ts) |
| Route, origin, session name | Allowlist | [access.test.ts](test/worker/access.test.ts) |
| Usage | Minute and daily limits | [limits.test.ts](test/worker/limits.test.ts) |

## Reporting a problem

Please open a GitHub issue for anything minor. For anything serious, use GitHub's private vulnerability reporting on this repository.
