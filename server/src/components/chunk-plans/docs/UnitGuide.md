---
edit-only-context: AI_DOC_PLUGIN/Formats/BaseDoc/BaseDoc.format.md
---

# ChunkPlan catalog

`createChunkPlans({root, repositories}).list(context, signal)` enumerates metadata
under the captured current issue. App supplies issue identity and freshness
together from the pure current-issue interpreter. This component knows
neither configuration storage nor reload; listing never selects or discovers a
comparison and never parses plan content. Exact-path acquisition remains with
`comparison`, independently of catalog scope.

The catalog uses public repository participation plus fresh canonical/no-follow
ancestor and regular-file checks. It visits only immediate conventional chunk
folders and their `ChunkPlan.md` leaf, omitting unsafe candidates. Incremental
directory iteration limits total immediate entries to 4096 and observes request
cancellation. App owns admission, deadline and draining the complete listing promise
on cancellation/shutdown. Filesystem calls already in flight settle before disposal.

Sort original decimal labels by descending normalized digit length and digit spelling,
then ascending exact workspace-relative path. This preserves arbitrary-width numeric ordering,
including leading-zero ties, without floating-point conversion or timestamps.
Labels are presentation; only `planPath` identifies a document.

Known unsafe/unreadable selected scopes and exceeded bounds yield unlistable with
no partial entries/default. Unknown I/O and cancellation propagate. No selection,
initial configuration unavailability, successful empty lists and stale accepted
selection remain distinguishable. The [API operation](../../../../docs/protocol/overview.md#list-current-issue-chunkplans)
owns wire vocabulary and client-visible behavior.
