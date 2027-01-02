# Comparison Guide

Owns the server-internal comparison contract. Concrete implementations live in
`internal/sources/`. Sources own discovery, request-local change facts and bounded
selected-file patches. The sources cover live working changes, exact-path
ChunkPlan previews, pinned GitLab MR versions and local Git commit comparisons.

## Comparison source contract

`ComparisonSource` is a server-internal contract for a selected source. Discovery
establishes change membership; its result can materialize a complete tree or read
one file without materializing unrelated files. `withMaterialized(options, use)`
keeps both sides available for lazy observations during `use`. Analysis runs
inside this scope; light `/changes` uses `materialize()` without it.

A live discovery can resolve baselines without freezing working bytes. A pinned
discovery fixes the inputs for each of its reads. The app's typed
comparison selector resolves a selection to a configured source. Historical
materializations and file results carry the discovery's pin, including a file
result with no matching change.
`ComparisonSelection` and its structural key belong here; HTTP owns URL grammar.
A ChunkPlan selection names a workspace-relative `ChunkPlan.md`, not an issue or
chunk number. The selector checks syntax; the source checks participation and
filesystem containment before opening it. HTTP routes consume the discovered
comparison without depending on its concrete source.

## Discovery and materialization

The working source's `discover()` observes startup
repository participation, fresh path boundaries and finalized change membership.
Its opaque token keeps comparison descriptors and a canonical ownership tree
private. Bulk tracked numstat and exceptional comparisons needed for reconciliation
remain discovery work; whole-addition/deletion statistics are deferred.

`materialize()` acquires complete statistics into a new tree. With `markdownBytes`,
it also measures eligible Markdown entries' base and current byte sizes from canonical
node paths and side kinds, including inferred directory sides. `fileDiff()` and
`fileContent()` acquire only the selected final pair's missing statistics and patch
or full-file content. All reuse the discovered comparison context without mutating
shared descriptors. Discovered facts and collected changes have
distinct types; only complete trees become analysis inputs and authorize `currentByteSize`.

The app shares in-flight discovery and retains successful discoveries by typed
selection within a fixed bound. Analysis refreshes only its selection; working
listing refreshes working changes. File reads reuse retained discovery without
rerunning analysis. Each request owns its materialization/patch work independently.
For working changes, bounded repository lanes cancel and join peers before
propagating failure. Omitting unrelated statistics also
excludes their failures from a selected-file operation; the
[change contract](../../../../docs/protocol/changes.md) owns that failure scope and observable limits.

## Historical reads

Historical discovery normalizes each raw Git pair within workspace and declared
repository boundaries. Counts, selected patches and full-file content reads use those
same pairs, with blob diffs for clipped renames and type changes. Ordinary materialization captures regular-file current sizes and any requested
Markdown measurements before closing the Git scope. Scoped materialization batches
sizes for all regular files on both sides, but reads payloads only on demand. One
local metadata directory or MR lease borrow spans materialization and the callback,
so retirement cannot interrupt admitted reads. Cancelling one blob read does not
invalidate the pin or cancel other reads.

## Local Git acquisition

A selection names one startup declaration and a single revision expression or
two range endpoints. A pasted GitLab commit link can also resolve to a
single-commit selection by matching the project against available declarations'
effective fetch origins using the configured GitLab origin alone (no remote
fetch or metadata token). Discovery binds the declaration to the live Git root and
resolves the expressions using local objects. Single-commit discovery reads the
first parent from the immutable commit header. A root commit uses the empty tree,
while an unavailable first parent refuses the comparison. A range uses its
resolved base and head directly.

Each later read revalidates the live repository root and uses the discovery's
resolved objects. Refresh resolves the requested expressions again and
invalidates the prior discovery on a proven binding change. A declared nested
alias keeps its logical review paths while it resolves to its captured root.
Local discoveries
retain only in-memory facts. Git operations borrow the original object store
through request-scoped Git metadata that isolates diffing from checkout attributes
and configuration. Read settlement precedes metadata removal.

## GitLab MR acquisition

The link resolver matches the project against available declarations' effective
fetch origins. Acquisition revalidates the live repository binding, reads the
latest saved version and selects a verified merge result or the saved pair per
[MR comparison semantics](../../../../docs/protocol/changes.md#gitlab-merge-requests).
Preview metadata shares the version lookup deadline. Discovery opens the selected
commits in a private Git store and owns it until it returns a successful candidate to app
collection. An unchanged version and pair with a matching live binding and reusable lease
can return the previous discovery. A proven binding change invalidates the
previous discovery. A failed replacement with a valid binding leaves it available.
If a needed object disappears, reopening the same pin skips the incomplete
local alternate and acquires the recorded commits from the approved remote.

Collection retires a replaced, evicted or unpublished discovery and joins
retirements on shutdown. Each source read borrows the lease before its first
await and keeps its captured version through completion. Retirement stops new
borrows. The Git store releases the reservation after admitted native work
settles and scratch cleanup succeeds.

## Working-change acquisition and patch context

Final descriptors retain effective Git modes, a resolved baseline and explicit
source-index, scratch-index or whole-addition context. Recreated and boundary-clipped
pairs acquire statistics for their finalized sides. Owned scratch indexes compare
existing HEAD objects against working paths without clean-filtering baseline bytes
again or writing source Git metadata.

Patch acquisition reuses that context with applicable repository attributes, filters
and algorithm. Existing pairs seed a scratch index with a baseline blob; normalized
new-file pairs need only a constant empty blob. Ordinary pairs retain source-index
ancestor attributes when working attribute files are absent; reconciled pairs retain
their selected scratch-index policy. Whole additions use native no-index clean/EOL
semantics. No normalized current-text buffers or synthetic pair trees are materialized.

Rename content identity comes from nonzero raw blob identities. Similarity scores
and line counts cannot establish whether a move changed content. Boundary clipping
and recreated-source splitting discard rename-only facts when final entries become
additions or deletions.

File reads validate the current reconciled leaf before statistics and before/after
patch or content acquisition, using strict traversal and no-follow regular-file metadata.
An absent collected side stays absent despite an ignored physical recreation.
Markdown byte acquisition runs serially within the existing repository lanes, reading
baseline blob sizes via `ls-tree -l` and current regular-file or symlink-target sizes
bounded by the raw input limit and Git binary classification.
The [analysis contract](../../../../docs/protocol/analysis.md#markdown-byte-sizes)
owns the public measurement and availability rules.

## File observations

Inside `withMaterialized`, `byteSize(node, side, signal)` and
`readText(node, side, { signal, maxBytes })` accept only nodes in the original
materialized tree, including inferred ancestors. Sides are `base` or `current`.
`synthetic` identifies previews without a file reader. Absent sides and non-files
are explicitly unavailable. Sizes include binary files;
text skips Git-classified binaries and rejects NUL bytes and invalid UTF-8. Text
preserves BOM and line endings and reports the raw byte count. Post-read `binary`
and `encoding` refusals also report `bytes` for analysis accounting; a binary
skip based on statistics reads nothing and omits `bytes`. The nonnegative
safe-integer cap defaults to and cannot exceed 4 MiB. Oversized files return
`too_large` with the effective limit, never a partial payload.

Working reads revalidate repository identity each time. Base reads share a lazy
repository preflight per scope; cancelling a waiter does not cancel its peers.
Current reads observe the live filesystem, not a snapshot. Drift, missing pinned
objects, cancellation, foreign nodes and calls after scope closure reject rather
than masquerading as unavailable content. Closure covers `currentByteSize` too.

Every materialized comparison supplies `currentByteSize(node, signal)` for its
own current regular files. The working source lazily observes metadata. It verifies
complete-tree membership, startup repository identity and current path boundaries,
rejecting symlink ancestors/leaves and new undeclared clones. Analysis owns reuse
within its run; the working source reads no content and caches no observations.
Missing or changed paths fail rather than becoming zero-byte files.
Historical-path discovery scope is deliberately more permissive than this physical
filesystem traversal.

## ChunkPlan acquisition

The source reads the emitted `Files` section from one ordinary local plan. It
freezes parsed membership and literal purpose notes in discovery, while each
materialization or selected-file request reacquires its own baseline bytes.
Discovery is live, never a promise that separate requests share a byte snapshot.

CREATE compares absence to notes, UPDATE prepends notes to the unchanged local
file, and DELETE compares the local file to absence. Notes retain their indented
source spelling with LF framing; local BOM, CRLF and missing-final-LF semantics
are preserved. Source-local patch formatting covers these three transformations
without Git, filters, temporary indexes or writes. Synthetic baselines identify
the exact plan path, and file sides omit Git modes. The
[change contract](../../../../docs/protocol/changes.md) owns supported syntax,
limits and refusal semantics.

Acquisition uses public repository participation with fresh ancestor checks,
canonical containment, no-follow regular-file reads and incremental byte bounds.
Missing CREATE directories are allowed after the existing ancestors pass checks.
A recognized entry refusal adds a path/action diagnostic beside the materialized
tree, never a fabricated node or hook signal. Selecting that entry returns
diagnostic-only `unavailable`; paths outside parsed membership cannot authorize
reads. Cancellation and unknown failures propagate, so they cannot be mistaken
for partial success.

Materialization processes one entry at a time, retaining only complete tree facts,
diagnostics and numeric represented-current sizes. `currentByteSize` returns that
same materialization's synthetic right-side UTF-8 byte length and validates exact
node membership. It does not reread the matching local file or retain content.
Scoped `byteSize` and `readText` return `synthetic` for all preview nodes: plan
notes are not observations of the files that implementation will produce.
Failed entries are absent from the tree and therefore never reach analysis hooks.

## Source boundaries

Sources are nested units under `internal/sources/`, exposed through the component surface.
They use `workspace-tree` vocabulary and its builder for canonical insertion, side
ownership and totals, and `workspace-repositories` for participation. Working-copy
comparison belongs here because it depends on workspace and nested-repository scope;
plain Git operations without workspace knowledge belong in `lib/git`.
