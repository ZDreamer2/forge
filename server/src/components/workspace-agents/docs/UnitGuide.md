# Workspace agents

## Local discovery

Connect to an existing Unix socket only. Even `hc server status` can start a
daemon. One scan negotiates generation 1 and reads the App document and live
terminals on the same connection. Close it before resolving space folders.

`herdr-app` layout and labels are App conventions, not a stable core schema.
Check every space's matching fields but interpret only the unique match's
layout. The two reads are not atomic: withhold conflicting entries. A terminal
can retain `reported: true` after returning to a shell; require current status
and a visible layout reference, never infer eligibility from process details.
A cached observation is not suitable for authorizing a later send or attach.

The last disconnect, budget expiry and shutdown cancel active work. A new
reader waits for socket drainage rather than joining a cancelled scan. A stuck
filesystem call cannot be cancelled: detach without waiting at shutdown, but
count abandoned calls until settlement. Healthy scans and submissions can
resolve folders concurrently. While any abandoned call remains, refuse new
scans, preflights and further filesystem work to avoid exhausting libuv.
Never cache a timeout or use a late completion to populate the cache.

## Local submission

Each send owns its connection and cancellation independently of discovery and
other sends. Recheck core identity, methods, layout and live eligibility within
three seconds. Keep reading the same socket across folder resolution: a lost
connection invalidates the preflight, not an invitation to reconnect. A blocked
agent remains eligible for core to decide; never force delivery.

At `terminal.send` the budget switches to 75 seconds to accommodate unfinished
input. The program can still change after verification. Only a valid turn
confirms submission; only known, consistent pre-delivery errors confirm refusal.
Treat other post-write failures as uncertain and never retry. Shutdown stops
admission and drains all sockets, not detached filesystem calls. See the
[HTTP contract](../../../../docs/protocol/overview.md#send-a-local-agent-message).

## Cross-workspace reads

Take one snapshot of the selected hub's registrations. Read local discovery
once, even without self-registration. Reuse it for every canonical self URL.
Different workspaces can share a core: deduplicate by server URL, not core ID,
then restore registration order and aliases. Neither reachability nor a local
Herdr failure gates peer reads. Never probe or update the hub from this path.

Each request runs up to four concurrent GETs against peers' **local** endpoint,
with no peer cache. Allow four seconds per peer and ten seconds overall for
peer work; queued URLs may expire without being tried. Validate the decoded
JSON (256 KiB, at most 1024 agents) before projecting it. A valid observation
can report an unavailable core; only peer read or validation failures and
budget expiry make the outer entry unavailable.

The peer budget cannot cancel the local scan. A caller disconnect cancels
only its own aggregate; shutdown aborts and drains all aggregates alongside
the local discovery owner.
