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
admit no further scan while it occupies the filesystem slot. Never cache a
timeout or use a late completion to populate the cache.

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
