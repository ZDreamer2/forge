# Local workspace agents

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
