---
edit-only-context: AI_DOC_PLUGIN/Formats/BaseDoc/BaseDoc.format.md
---

# Current issue documents

`createIssueDocuments({root, repositories}).read(context, signal)` reads the
roadmap and spec under one accepted selection. App captures identity and
freshness together and owns cancellation and draining the read. Each request
reads live files, including when a rejected reload leaves the selection stale.

Validate literal directory spelling before resolution. Repository participation
allows the workspace or a declared repository root as the issue directory.
Each leaf must separately participate as a file, even when absent. Scope
traversal can stop at a symlink, so check canonical directory ancestors as
well as opening the leaf with no-follow and nonblocking flags.

Refuse the whole selection when the directory fails validation. Keep expected
leaf refusals local so the sibling remains useful. Bound allocation and reads
by the observed regular file size plus one byte, check file identity and
metadata around acquisition, then decode strict UTF-8 preserving the BOM.
Path rechecks mitigate swaps but provide neither descriptor-relative isolation
nor an atomic snapshot across files. Cancellation and unexpected I/O propagate.

Validate roadmap structure from the available `IssueRoadmap.md` text alone.
Structural errors yield diagnostics alongside the original Markdown; they
neither fail the read nor affect `IssueSpec.md`. The
[API operation](../../../../docs/protocol/issues.md#read-current-issue-documents)
defines the grammar, response fields, content limits and refusal reasons.
