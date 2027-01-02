# http-api Guide

Owns domain HTTP endpoints, consuming selected sources and mapping domain results
into browser-safe `api-contract` shapes. It combines sources with analysis; domain
rules remain with their respective owners.

Change routes await shared discovery under independent app-owned request budgets.
Listing refreshes working changes; analysis refreshes its validated comparison
selection, while file reads reuse that selection's retained discovery. The common
query parser owns URL grammar and returns comparison-domain selection data to app
injection; components never import app selectors. After discovery, each route
checks its signal before starting source work.
Source work (tree materialization, file patches and file observations) registers with
the request owner for abort and drain before disposal. Shared discovery remains
independently owned; arbitrary authored-handler promises may be abandoned when
they do not cooperate. `app` owns admission, controllers, shutdown, mounting and
Host/Origin protection.

`/changes` materializes a tree with line statistics and projects a flat list
without handlers. Only `/changes/analysis` requests character deltas during
materialization, before handlers run. The request owner drains `withMaterialized`
and each lazy probe. The scope keeps historical objects available through analysis;
the route forwards `synthetic` and maps `currentByteSize`, `byteSize` and `readText`
back to nodes of that same materialized tree. Source diagnostics and synthetic identity are projected beside
the analyzed nodes; refused entries never enter the tree or handler traversal.

The file route validates literal canonical paths and optional short/all context,
then requests selected statistics and patch acquisition directly from discovery.
The [source](../../comparison/docs/UnitGuide.md) owns membership, side ownership
and finalized comparison context; HTTP maps those facts without constructing an
incomplete analysis tree. Excluded participation maps to forbidden; operational
failures become sanitized internal errors.

At startup, `resolveWorkspaceGuidance` validates and projects the
`workspace-config` composition for the workspace and every rooted participant.
`app` retains and injects this wire snapshot; analysis serializes it without
per-request resolution. Ordering remains owned by `workspace-config`.

Analysis mapping supplies explicit root/child adjacency and response-local owner
and handler definitions, preserving safe literal keys. The
[API contract](../../../../docs/protocol/overview.md) and its linked detail contracts own
wire shapes, operation-scoped statistics failures, context semantics, limits and
read-only effects.
