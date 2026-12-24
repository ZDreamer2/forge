# Workspace summaries

`createWorkspaceSummary` owns only the Git portion of the [summary endpoint](../../../../docs/protocol/overview.md#read-local-workspace-summary). HTTP adds accepted issue state at response time. Neither startup nor an idle server schedules Git work.

## Observation scope

Keep startup declaration order even when workers finish out of order. Bind each available declaration to its live Git root (including declared aliases) before counting: otherwise Git can silently discover an enclosing checkout after a nested repository disappears. Restrict **every** command, including that binding, to local access. A partial clone may have all required commits without having blobs; do not require a complete object store or trigger lazy fetches.

Count the upstream range directly on the common path. Diagnose failures before trying the remote-tracking defaults: both branch remote and merge keys mean a configured upstream, even when pruned. A failed walk is not evidence that the branch has no upstream. The [wire contract](../../../../docs/protocol/overview.md#read-local-workspace-summary) lists fallback precedence and unknown states.

## Sharing and stopping work

A refresh must not inherit work that began before it arrived. Keep one running scan and at most one waiting group for the next scan. This serializes cache publication and bounds Git concurrency across callers. A caller leaving removes only its own subscription. Drop an empty waiting group; abort a scan that loses its last subscriber, but keep its slot occupied until all workers drain.

An individual command failure is a repository observation. Expiry of the whole scan budget instead stops outstanding probes and returns completed entries with unavailable placeholders, without publishing to cache. Shutdown rejects both groups, stops admission and waits for worker drainage, including Git process-group cleanup.

## On-demand aggregation

`createWorkspaceSummaries` runs the local observation alongside a per-request queue of distinct canonical peer URLs from one selected-hub snapshot. Skip the active server's URL and project its final local result into every matching registration. Read the accepted issue after both branches settle. Neither reachability nor a stale snapshot suppresses a peer read.

Four workers request only the local summary endpoint, without redirects or forced refresh. Reconstruct the expected variants and verify the aggregate maximum before exposing peer data. The 64 KiB limit applies after decompression. Each peer gets six seconds; after 15 seconds stop dispatching and drain outstanding requests, retaining completed results. Registration order is fixed, so repeated stalls can leave later peers unobserved.

The peer budget never cancels a local subscription. A local error cancels peer work; disconnect cancels both branches for that request. Shutdown stops admission and drains all requests; the local scan owner separately drains shared Git workers.
