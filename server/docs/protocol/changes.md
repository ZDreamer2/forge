# Workspace changes and file diffs

Detailed contract for workspace change comparison, ownership, observation and file
diffs. Use with the [Workspace Server API](overview.md), which owns shared HTTP
access/failures and operation summaries. The endpoint path is relative to `/api`.

## Participation and comparison

File/change paths are workspace-relative POSIX paths inside the canonical workspace,
even when the main Git root extends above it. Absolute identity roots are descriptive,
not access authority. Only declared repositories participate: nested declarations
are distinct, missing-at-startup repositories remain excluded until restart, and
loss of an available repository fails collection. Exclude Git internals, gitlinks
and undeclared clones/contents; gitlink transitions expose only the ordinary side.

Working changes and historical comparisons use Git's `--ignore-cr-at-eol` for line counts
and hunks at every context size. Git treats CRLF and LF as equivalent for line
comparison while preserving indentation, internal and trailing spaces, and
independent changes such as renames and mode changes.

Working changes compare HEAD with working content plus non-ignored untracked files:

- Git owns attributes, trusted filters, stat-cache/index flags and effective
  `core.fileMode`/`core.symlinks` semantics. Staged edits restored to HEAD disappear;
  assume-unchanged/skip-worktree edits may remain hidden.
- Reconcile same-path non-ignored recreations of staged deletions/rename sources by
  normalized content/effective mode: identical restorations disappear; changed ones
  become modifications. A recreated rename source splits into a destination addition
  and reconciled source. Ignored recreations absent from Git's untracked list remain
  deletions.
- Only Git-reported renames carry `from`; unstaged moves are deletion/addition. Scope
  both rename sides: crossing moves become in-scope additions/deletions without
  outside paths. Unborn HEAD uses an empty baseline. Scoped unresolved conflicts fail
  collection even with an empty diff.
- Binary, mode/type and zero-line-count changes remain entries. UTF-8 filenames
  preserve tabs/newlines/spaces. Invalid filename encoding or any required
  Git/read/filter/normalization failure returns `internal_error` without partial results.

This is practical Git comparison, not exhaustive physical/staging equivalence or
authority for broader dirt capture, checking or staging scopes.

## Comparison selection

Analysis and file reads take a selection from the query:

| Selection | Parameters |
| --- | --- |
| Working changes | Omit comparison parameters or use `comparison=working-changes`. |
| ChunkPlan | `comparison=chunk-plan&planPath=<exact workspace-relative ChunkPlan.md>`. |
| GitLab merge request | `comparison=gitlab-mr&repo=<declared repository path>&mr=<IID>`. Use `.` for the workspace participant. The IID is a positive safe decimal integer written without a sign or leading zeroes. |
| Local single commit | `comparison=git-commits&repo=<declared repository path>&mode=single&commit=<rev>`. |
| Local commit range | `comparison=git-commits&repo=<declared repository path>&mode=range&base=<rev>&head=<rev>`. |

File reads additionally require `path` and allow `context=3|all`. Decode query
values once. Reject empty, unknown, duplicate or irrelevant parameters and
noncanonical paths as 400 `invalid_request`. `/changes` always selects working
changes. Each request carries its own selection.

Forbidden plan containment/participation returns 403 `forbidden`. A selected plan
that cannot be opened returns sanitized 500 `internal_error`; malformed or ambiguous
plan syntax returns 400.

## Historical comparisons

Both historical sources compare exact committed sides. Clip renames at participation
boundaries and calculate counts and patches for the resulting sides. Exclude Git
attributes, external diff drivers and textconv. Send the exact path reported by
analysis. A backslash or leading drive-like prefix in a historical path is literal.

Analysis and every successful file variant, including `not_changed`, identify the
pin used throughout the operation in `comparison`. The selection uses the query
parameters above. File requests can use the prior discovery while replacement
discovery is pending or fails, provided its repository binding still holds.
Successful discovery publishes the pin before per-request analysis runs. A later
statistics or hook failure leaves that discovery in place. An established binding
change invalidates prior discovery. Compare pins before combining separate reads.

Required discovery, binding, object or measurement failures and capacity or deadline
refusals return sanitized 503 `comparison_unavailable`. Selected-file content and
patch-size refusals use the file result variants below.

### Local Git commits

`GET /changes/git-commits/resolve?url=<link>` and HEAD resolve a canonical
`https://<configured authority>/<namespace>/<project>/-/commit/<sha>` URL
(optional `?query` and `#fragment` are ignored) to one declared repository and
single-commit selection `{kind: "git-commits", repository, mode: "single", commit}`
with `Cache-Control: no-store`. Matching probes available declared repositories'
effective fetch origins using only the configured GitLab origin (no metadata
token or remote fetch). Invalid link spelling or origin returns 400; unconfigured
origin or no unique matching declaration returns 503 `comparison_unavailable`.

Select one available declared repository. Use `.` for the workspace participant.
Each revision accepts one Git commit expression of up to 1024 UTF-8 bytes, including
refs, SHAs, tags, ancestry, peeling and reflogs. Option-like inputs, NUL or line
breaks, path selectors, revision exclusions such as `^A` and multi-object forms
such as `A..B`, `A...B`, `A^!`, `A^@` and `A^-` return 400. A valid expression
that fails to resolve to a local commit returns 503.

Single mode compares the first parent against the commit, including for merges.
A true root compares against the empty tree. A missing first parent returns 503.
Range mode compares base against head directly, with the semantics of
`git diff <base> <head>`.

The pin is `{kind: "git-commits", repository, base, head}`, where both IDs are full
commit OIDs and a true root has `base: null`. A represented file carries
`baseline: {kind: "commit", oid}` or `baseline: {kind: "empty-tree"}` for a true root.
The discovery key uses the requested mode and revisions. Each analysis resolves
those revisions again, so Refresh can observe a moved ref.

Reads validate the live repository binding and use only the declared repository's
local objects. An available nested repository alias retains its declared path
in the selection and file paths. The workspace files, Git index, refs and object
store stay read-only.
Recover missing objects by making them available in the checkout and retrying.

### GitLab merge requests

`GET /changes/gitlab-mr/resolve?url=<link>` and HEAD resolve one canonical
`https://<configured authority>/<namespace>/<project>/-/merge_requests/<IID>`
URL. The resolver also accepts `/edit` or `/diffs` after the IID. All three forms
allow one trailing slash, but no query or fragment. The resolver matches the
project path against the effective fetch origins of available declared repositories
using bounded local Git probes. One match returns 200 with `{kind: "gitlab-mr", repository, iid}` and
`Cache-Control: no-store`.
The result names a selection. GitLab metadata and Git objects are acquired when
that selection is opened.

Each discovery reads GitLab's latest saved diff version. For an open MR, Forge
prefers the diff from the current target tip to GitLab's existing simulated merge
commit. Its two parents must match the target tip and the saved source head,
in that order, and the MR's source SHA must still match. If the MR reports
conflicts, the ref is missing or stale, or preview metadata is unavailable,
Forge uses the saved version's base and head instead. Forge never asks GitLab
to regenerate the merge ref.

GitLab metadata uses the server's configured HTTPS
origin and metadata credential. Acquisition can reuse local Git objects and
uses the declared repository's fetch transport and its noninteractive credentials
for missing objects. Acquired objects live in private temporary storage. The
workspace and its Git index, refs and object store are read-only.

Analysis and every successful file variant, including `not_changed`, carry
`comparison: {kind: "gitlab-mr", repository, iid, versionId, base, head, mergeResult?: true}`.
`versionId` identifies GitLab's saved diff version. `base` and `head` are the
exact full commit IDs compared. `mergeResult: true` distinguishes a simulated
merge from a saved diff. On Refresh the pair can change without a new version.
Represented patches use `baseline: {kind: "commit", oid}`
with `oid` equal to `comparison.base`.

Analysis refreshes that selection and can reuse a retained discovery when its
binding and pin are unchanged and its objects are still usable.
When a required object is missing from a retained store, a subsequent Refresh
can reacquire the same pin from its approved remote within the acquisition bounds.

The server bounds lookup time, Git output, private storage, retained selections
and concurrent acquisition. Replacement, eviction and shutdown release private
storage after admitted reads settle. Invalid link spelling or origin returns
400. Disabled support, no unique approved declaration, unavailable metadata or
required Git objects, exhausted acquisition capacity and MR request timeouts return sanitized 503
`comparison_unavailable` for the requested selection. A subsequent request can
retry.

## Synthetic ChunkPlan preview

Read one `## Files` section ending at the next level-1/2 heading. Supported rows
are top-level `- CREATE|UPDATE|DELETE` with one backticked canonical workspace path
or one local document-relative Markdown link (including angle-wrapped destinations).
Decode link destinations once; remote URLs, queries, fragments, duplicate or
contradictory addressable paths, and unsupported row syntax fail the plan.
Indented nonempty purpose lines are literal text, normalized to LF and ending with
one LF. Inline markup and note links are never executed or opened.

CREATE compares absence against notes alone; UPDATE compares the current ordinary
local file against notes immediately followed by its unchanged bytes; DELETE
compares the current ordinary local file against absence and contains no notes.
Preserve baseline bytes, including BOM, CR/LF and final-newline state. Patches are
review framing, not executable implementation changes. Empty DELETE baselines are
metadata-only.

Represented synthetic file results carry `baseline: {kind: "synthetic", planPath}`.
Synthetic sides omit Git `mode` facts; absence remains distinct from empty
content. No Git object identities are invented. Short/all patches use the same
synthetic transformation.

Plan reads are bounded to 1 MiB and 1024 entries; baseline and synthetic current
text to 8 MiB each; patches to 4 MiB. Require strict UTF-8 without NUL. Reject
symlinks, nonregular files, unsafe ancestors and undeclared/missing repository
participation, including boundaries created since startup. Missing CREATE ancestors
are allowed after validating the existing chain. No acquisition invokes Git,
filters or hooks, or writes files, refs or index. Trusted analysis hooks run later.

Recognized entry refusals (including CREATE collisions and missing UPDATE/DELETE
baselines) produce diagnostics with `action`, `code`, `message`, and a destination
reference. Refused entries have
no tree node, sides or invented counts. A destination without a canonical ordinary
workspace path uses the 1-based Files entry number (`entry`) instead of `path`;
it is analysis-only and cannot be selected. Selecting a refused member with a path returns
`{kind: "unavailable", path, baseline, diagnostic, codebases: {}}` without statistics.
Unknown paths return `not_changed` without authorizing reads. Cancellation,
shutdown, deadlines and unexpected failures propagate rather than becoming partial
success. Discovery freezes parsed membership/notes only; each request reacquires
local baselines and may observe newer bytes.

## Ownership definitions

Changes, analysis and file responses include response-local `codebases`:
`{ "<root-key>": { "id": "stable-guide-id", "root": "path", "guidance": "path" } }`.
All fields are required. Map keys and side owner references are normalized
workspace-relative source roots (`.` allowed). `id` identifies the guide independently
of checkout placement and never substitutes for a root key. `guidance` is
workspace-relative and may point outside the workspace without granting file access.
Include only referenced rooted owners; rootless guides create no synthetic owners.
Definitions expose neither ancestry nor legacy `type`.

Ownership resolves lexically per present side: closest containing registered root
wins; unmatched paths have no owner. Rename membership deduplicates base/current
owners in that order. All response object keys, including `__proto__`, are ordinary data.

## Observation, effects and lifecycle

Change listing and analysis start fresh discovery or join discovery already in
flight for the same selection. The server retains a bounded set of successful
discoveries keyed by comparison selection. Refresh affects only its selection.
File reads discover on a miss or after eviction. Admission can fail when no slot
is available. A client disconnect leaves shared discovery running. Discovery has
finite command, output and total time bounds.

Working changes and ChunkPlan reacquire current content as live observations.
Historical sources use retained commit pins under the
[historical comparison rules](#historical-comparisons). Analysis and patches are
computed per request across all sources.

Change listing, analysis and file requests each have an independent 30-second budget
including discovery wait. Each owns its statistics acquisition and subsequent source
work, with independent cancellation and abort/drain on failure, disconnect, timeout
or shutdown. File reads do not wait for another request's unrelated statistics.
Shutdown closes HTTP, stops admission, cancels/reaps owned Git/filter descendants
and removes temporary resources after settlement. Cooperative cancellation cannot
preempt synchronous trusted JavaScript.

For working changes, support complete local Git repositories; refuse partial/promisor
repositories before object-demanding work to prevent lazy fetch. Trusted filters/configuration remain
active; external diff/textconv, optional writes, fsmonitor and hooks are disabled.
Ignore ambient Git root/index/worktree redirection. Server commands preserve
source/index/ref/object contents, though native Git may freshen shared-index mtimes.
YAML configuration is data-only. Trusted filters and analysis handlers execute
outside the read-only effects guarantee.

## Read file diff

`GET /changes/file?path=<canonical-change-path>[&context=3|all]` selects a change
from the retained or newly discovered selected comparison without handlers.
For working changes, membership, pairing, and any statistics already acquired during discovery can be
older than the live patch bytes. Read changes or analysis again to refresh those
facts; a newly changed file need not be visible beforehand. Statistics and patch
acquisition use only the selected finalized pair and resolved comparison context;
unrelated statistics-only work and its failures are excluded. See the
[historical failure rules](#historical-comparisons) for recoverable historical reads.
Unexpected statistics, read or patch failures return `internal_error` without
partial success.

Default `context=3` returns three unchanged lines around hunks; `all` returns complete
represented context around changed payloads for expansion. Working patches retain
final reconciled sides, applicable attributes, trusted filters and diff algorithm.
Git-backed patches preserve the context rows and missing-newline markers Git emits.
A shared context row carries one payload for both sides. Full-file read-only text
reads use `GET /changes/file/content` below.

An unchanged/disappeared working selection returns `{kind: "not_changed", codebases: {}}`.
A refused synthetic member returns the diagnostic-only `unavailable` result
described above. Represented comparisons carry `path`, `repo`, `changeKind`, rename-only `from`, `statistics`,
`codebases`, `context` (`3` or `"all"`), `base`, `current` and resolved `baseline`
(`{kind: "commit", oid}`, `{kind: "unborn"}`, `{kind: "empty-tree"}` or `{kind: "synthetic", planPath}`).
Statistics/definitions use shared shapes. Each side is
`{path, kind, mode?, present, codebase?}` with `directory`/`file`/`symlink` kind.
Working and historical sides carry Git modes. Synthetic sides omit them.
Absence differs from an empty file.

| `kind` | Additional result |
| --- | --- |
| `text` | Complete Git-style unified review `patch`, with quoted workspace-relative headers, change metadata and missing-newline markers. |
| `metadata_only` | A retained entry with no text hunks, including Git entries with zero line counts. Complete context expands existing hunks only. |
| `unsupported` | `reason`: `binary`, `encoding` or `too_large`; the latter includes `limitBytes`. No partial patch. |

## Read full file content

`GET /changes/file/content?path=<canonical-change-path>` returns read-only full-file
text content scoped to the active comparison selection (same comparison query parameters
and canonical path rules as `GET /changes/file`, rejecting `context`). It shares the
request budget, discovery reuse, historical pin identity, `not_changed`, `unavailable`,
ownership and read-only guarantees of `GET /changes/file`, bounded to 4 MiB of strict
UTF-8 without NUL bytes.

Represented results carry the shared `path`, `repo`, `baseline`, `changeKind`, optional
`from`, `base`, `current`, `statistics`, `codebases` and optional historical `comparison`:

| `kind` | Additional result |
| --- | --- |
| `text` | `side` (`"current"` for modified, added, renamed and metadata-only text entries; `"base"` for deleted text entries) and `content` (exact UTF-8 text; synthetic notes/text for ChunkPlan entries; target text for symlinks). |
| `unsupported` | `reason`: `binary`, `encoding`, `too_large` (with `limitBytes`) or `non_text` (e.g. directory-only entries). |

For working changes, never clean-filter HEAD blobs again. Whole additions follow
applicable clean/EOL rules; raw disk-byte preservation is not promised. Preserve represented CR/LF, BOM
and final-newline payload bytes. Symlinks expose target text, never referents,
including `core.symlinks=false` placeholders; never traverse current symlink
ancestors. Directory transitions compare only file-like payloads, retaining
directory sides and separate descendants. Type transitions use byte-pair
hunks/counts and independent kind metadata without guaranteeing executable
`git apply` semantics.

## Patch context and limits

- Decode queries once. Require one nonempty canonical workspace-relative POSIX
  `path`; optional `context=3|all` and the shared selection parameters are allowed.
  Reject unknown/duplicate parameters, absolute/platform escapes, NUL, empty/dot/dot-dot or `.git` segments.
  Preserve literal spaces, tabs, newlines, `#`, `%`, `?` and Unicode. Supplied roots,
  refs or OIDs cannot authorize access.
- Limit final patches to 4 MiB before JSON escaping and raw current regular input
  to 8 MiB. Return strict UTF-8 without NUL, respecting Git binary classification.
  Validate returned hunks/context, not all unshown bytes. Complete context may fail
  for size/encoding/binary bytes while short context succeeds; clients retain the
  short diff and show expansion failure. Never truncate successful output. Bounds
  exclude native Git/filter allocations before stdout; application output/buffers,
  temporary resources and lifetime remain bounded.
- For working changes, fix the baseline per discovery. Context reloads still read
  live working bytes; clients own freshness and reject incompatible initial/expanded
  results. A required side disappearing/changing kind or an
  available participant/Git/read/filter failure returns `internal_error`, not missing
  content. Unknown paths cannot authorize reads. Shared budget, cancellation,
  draining and read-only rules apply.
