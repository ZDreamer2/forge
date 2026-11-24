# Comparison Guide

Owns the server-internal comparison contract. Concrete implementations live in
`internal/sources/`. The working-changes source owns fresh discovery,
request-local change facts and bounded selected-file patches.

## Comparison source contract

`ComparisonSource` is a server-internal contract for a selected source. Discovery
establishes change membership; its result can materialize a complete tree or read
one file without materializing unrelated files. Analysis content reads belong to
the materialized tree's right-hand side.

A live discovery can resolve baselines without freezing working bytes. A pinned
version identifies fixed comparison inputs within the selected source; reads must
use those inputs or fail, not fall forward to a newer version. Selection and
version transport are outside the interface. The app's typed comparison selector
resolves a selection to a configured source; only working changes is wired in
production. The ChunkPlan prototype selection names an exact workspace-relative
`ChunkPlan.md`, not an issue or chunk number. The selector checks path syntax;
checking filesystem containment and opening the document belong to the eventual
source. HTTP routes consume the discovered comparison without depending on its
concrete source.

## Discovery and materialization

`index.ts` exposes `createWorkingComparison`. The working source's `discover()` observes startup
repository participation, fresh path boundaries and finalized change membership.
Its opaque token keeps comparison descriptors and a canonical ownership tree
private. Bulk tracked numstat and exceptional comparisons needed for reconciliation
remain discovery work; whole-addition/deletion statistics are deferred.

`materialize()` acquires complete statistics into a new tree. With `characterDeltas`,
it also measures eligible entries from canonical node paths and side kinds, including
inferred directory sides. `fileDiff()` acquires only the selected final pair's missing
statistics and patch. Both reuse the discovered baseline and comparison context
without mutating shared descriptors. Discovered facts and collected changes have
distinct types; only complete trees become analysis inputs and authorize `currentByteSize`.

The app shares in-flight discovery and retains the latest successful discovery
for file reads. Listing and analysis refresh it. Each request owns its
materialization/patch work independently. Bounded repository lanes cancel
and join peers before propagating failure. Omitting unrelated statistics also
excludes their failures from a selected-file operation; the
[change contract](../../../../docs/protocol/changes.md) owns that failure scope and observable limits.

## Comparison and patch context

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
patch acquisition, using strict traversal and no-follow regular-file metadata.
An absent collected side stays absent despite an ignored physical recreation.
Character acquisition shares current-side validation and the bounded patch path,
using zero context so unchanged payload need not be read into the counter. It runs
serially within the existing repository lanes. After validating the current side,
proven equal-blob renames can return zero without a patch; otherwise check the raw
input limit and Git binary statistics before requesting forced-text output. Count
only hunk payload; a missing-final-newline marker removes the synthetic LF, not a
represented CR. Invalid framing fails acquisition rather than becoming `null`.
The [analysis contract](../../../../docs/protocol/analysis.md#markdown-character-delta)
owns the public measurement and availability rules.

## Current-file size

The materialized comparison's `currentByteSize(node, signal)` lazily observes metadata for collected current
regular files. It verifies complete-tree membership, startup repository identity and
current path boundaries, rejecting symlink ancestors/leaves and new undeclared
clones. Analysis owns reuse within its run; the source reads no content and caches
no observations. Missing or changed paths fail rather than becoming zero-byte files.
Historical-path discovery scope is deliberately more permissive than this physical
filesystem traversal.

## Source boundaries

Sources are nested units under `internal/sources/`, exposed through the component surface.
They use `workspace-tree` vocabulary and its builder for canonical insertion, side
ownership and totals, and `workspace-repositories` for participation. Working-copy
comparison belongs here because it depends on workspace and nested-repository scope;
plain Git operations without workspace knowledge belong in `lib/git`.
