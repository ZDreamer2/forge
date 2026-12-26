# Remote window

`createRemoteWindow` owns in-memory subscriptions for externally controlled Forge
browser windows and loopback navigation delivery/relay. It reads no files, mounts
no routes and performs no workspace or hub operations. HTTP framing and JSON body
parsing stay in `http-api`.

## Validation and local delivery

`remote-window` owns window ID syntax (`^[a-z0-9][a-z0-9_-]{0,31}$`) and loopback
target URL validation (`http://127.0.0.1:<port>/` with optional query/hash, no
credentials, backslashes or control characters, up to 4096 bytes). `subscribe` and
`navigate` return typed validation results so `http-api` maps invalid inputs to 400
without duplicating domain rules.

Local delivery writes to every active subscriber registered for the matching window
ID and returns `{ ok: true, delivered: true }` without touching peers. Listener send
failures are isolated so one broken sink does not block sibling subscribers.

## Peer relay and shutdown

When no local subscriber matches and `relay` is not `false`, `remote-window` inspects
the targets supplied by `app` (hosted hub registrations when available, otherwise the
selected hub's learned registrations), deduplicates them, skips `selfUrl` and ignores
non-loopback URLs.

Up to four concurrent workers POST `{ window, url, relay: false }` to each peer's
`api/remote-window/navigate` via `lib/json-fetch` (manual redirects, no credentials,
4 KiB decoded response limit, 1.5-second shared deadline). The first `{ delivered: true }`
response aborts remaining peer requests. Fetch and timer dependencies are injectable
for deterministic tests.

`close` is idempotent: it rejects subsequent subscriptions, closes active subscriber
sinks, aborts in-flight relays and waits for them to settle.
