# Workspace Server API

Contract for the server-owned workspace interface, independent of runtime support
or release status. Paths are relative to `/api`; HTTP schemas are independent of
workspace-authoring types and renderer models. Detailed [change and file semantics](changes.md)
and [analysis semantics](analysis.md) live in companion contracts.

## Shared contract

### HTTP access and failures

One server serves one workspace at `http://127.0.0.1:<port>`. Every request MUST
have Host exactly `127.0.0.1:<port>`; any Origin MUST equal that address, though
Origin MAY be absent. Reject foreign/`null` origins, aliases such as `localhost`,
wrong ports and malformed authorities. Forwarded headers do not replace Host/Origin.
Apply access checks before routing/method handling, including HEAD, OPTIONS and
unknown paths; return no permissive CORS headers.

Failures use `{ "error": { "code": "...", "message": "..." } }`:

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | Invalid query, media type, request body or ineligible issue selection. |
| 403 | `forbidden` | Failed authority/origin checks or excluded workspace participation. |
| 404 | `not_found` | Unknown operation. |
| 405 | `method_not_allowed` | Unsupported method on a known operation; `Allow` lists supported methods. |
| 500 | `internal_error` | Operation failure. |
| 503 | `comparison_unavailable` | The GitLab link or selected comparison could not be resolved or opened. |
| 503 | `internal_error` | Hosted hub registrations initially unavailable. |

Routing/middleware share this envelope. Messages omit stacks, environment values
and raw subprocess output. Inspection HEAD MAY perform GET without a response body;
both are read-only. After access checks, unsupported methods including OPTIONS
return 405 on known paths and 404 on unknown paths. Startup failures instead emit
terminal diagnostics and exit nonzero.

### Reload local configuration

`POST /configuration/reload` requires `Content-Type: application/json` (optional
charset allowed), no query parameters and an empty JSON object `{}` of at most
1024 bytes including whitespace. Invalid requests return 400 before reload. Every
other method returns 405 with `Allow: POST` after the shared access checks.

A completed reload returns 200 `{ok, concerns}` with keys `serverHubUrl`, `servers`
and `currentIssue`. Each concern contains:

- `status`: `accepted` or `rejected`.
- `source`: `{scope: "user" | "workspace", path: string, provenance: "file" | "default"}`
  identifying the attempted source; an absent source uses default provenance.
- `retainedPriorValue`: true only when rejection retained an earlier accepted value.
- `diagnostic`: bounded field-level explanation, present only on rejection.

`ok` is true only when every concern accepts. Rejection retains the prior accepted
value or leaves the concern unavailable; other valid concerns still apply. Accepted
deletion resets a concern to absence or an empty list. Responses expose no accepted
values, raw documents or unrelated workspace state. Unexpected failures use the
sanitized 500 envelope.

On an active hub host, reload applies the accepted registration list even when
another concern rejects. Concurrent reloads apply in order; responses do not wait
for availability probes or selected-hub fetch success. The same serialization applies
the accepted hub selection even when another concern rejects, draining superseded
fetches before returning. An unchanged selected URL preserves work and observations
without forcing a refresh. Rejected registrations retain the live list. Reload cannot
toggle hosting, edit configuration files or write current-issue selection.
Workspace registries, guidance selection, extensions, repositories, ports, GitLab
origin and credential, the chooser's developer directory and service installation
are startup-only settings.

### Inspect current issue

Every server exposes `GET /issues/current` and HEAD for inspection, and PUT for
selection. Other issue selectors and `/current-issue` return 404. Queries return
400. Unsupported methods return 405 with `Allow: GET, HEAD, PUT`. Shared access
checks apply. Successful inspection returns 200 with `Cache-Control: no-store`
and `{status, issue, stale}`:

- `status: "selected"`: `issue` is `{id: string | null, forgeDirectory: string}`.
  The ID is the leading basename number followed by `-` or the end of the name;
  leading zeroes are preserved. Nonmatching names have a null ID. The directory
  is workspace-relative inside the workspace (`.` for its root), otherwise absolute.
- `status: "none"`: accepted absence, with `issue: null`.
- `status: "unavailable"`: selection has never been accepted, with `issue: null`
  and `stale: true`.
- Selected/absent context has `stale: true` after a rejected current-issue reload
  retained its accepted value. Successful reload or a successful programmatic
  selection write clears staleness. Selection value and freshness are observed
  together from the configuration owner.

Reads expose accepted selection without rereading disk, looking up external
trackers, parsing IssueSpec, validating existence or writing state. Explicit
`POST /configuration/reload` rereads selection and other local configuration;
read current issue afterward for the result. Other concerns' rejection does not
prevent valid issue context from updating. Responses omit configuration sources,
diagnostics and unrelated state. Selection denotes intended work, not verified
issue existence.

### List and select issue directories

`GET /issues/choices` and HEAD return 200 with `Cache-Control: no-store` and
`{status, plansDirectory, entries}`. Queries return 400 and unsupported methods
return 405 with `Allow: GET, HEAD`. Unexpected failures use the sanitized 500
envelope.

- `status: "available"` means the server enumerated its configured
  `plans/{developer}` successfully, including a successful empty list.
- `status: "unavailable"` means the developer scope is unconfigured, unusable
  or exceeds the 4096 immediate-entry limit. It returns empty entries. A known
  `plansDirectory` is the exact workspace-relative scope, otherwise it is null.

Each entry is `{forgeDirectory: string}`. Entries are immediate ordinary
directories sorted by exact path ascending. Eligibility uses the literal
workspace-relative path grammar for [ChunkPlan comparison paths](changes.md#comparison-selection),
with exactly one child segment below the configured scope. It excludes files,
symlinks and symlink ancestors. Issue naming and IssueSpec presence have no role. The choice describes
workspace-contained directory metadata. Catalogs and comparisons apply their own
repository participation rules.

`PUT /issues/current` accepts `Content-Type: application/json` (optional charset),
no query parameters and only `{forgeDirectory: string}`. The body is limited to
4096 bytes including whitespace. The server revalidates the exact target on each
request. A 400 confirms rejection before state replacement. A successful write
returns 200 with `Cache-Control: no-store` and the current-context shape for the
selection accepted by that write. The write changes the saved current issue
without changing other accepted configuration values.

An unexpected error uses the sanitized 500 envelope. A lost response or 500
can leave the outcome unconfirmed. Retry the same path or reload local
configuration and read current context to recover.

### List current-issue ChunkPlans

`GET /issues/current/chunk-plans` and HEAD return a bounded, read-only catalog for
the accepted current issue. Other issue selectors return 404.
Queries return 400; other methods return 405 with `Allow: GET, HEAD`. Shared
access checks apply. Successful inspection returns 200 with `Cache-Control: no-store`
and `{status, issue, stale, entries, defaultPlanPath}`:

- `status: "available"`: a successful list, including an empty `entries` array.
- `status: "none"`: accepted absence, with `issue: null`.
- `status: "unavailable"`: initially unavailable selection configuration, with
  `issue: null` and `stale: true`.
- `status: "unlistable"`: a selected issue cannot be safely enumerated, including
  missing/non-directory or outside-workspace selections and exceeded entry bounds.

`issue` uses the current-issue `{id, forgeDirectory}` vocabulary and identifies the
selection captured with its freshness at the start of this read. A stale accepted
selection remains listable. Reads do not reload configuration. Non-available
states have empty entries and a null default. Unknown operational errors use the
sanitized 500 envelope rather than an empty successful list.

Only immediate conventional `{NN}-{Name}/ChunkPlan.md` ordinary files under that
issue participate, with at least two decimal digits. Symbolic links, Git internals,
excluded repositories, missing plan leaves and unsafe candidates are omitted.
Each entry contains its exact workspace-relative `planPath`, original digit label
`chunkNumber` and chunk directory suffix `name`. Entries sort by numeric chunk
number descending without precision loss, then ascending exact `planPath`; mtime
has no role. `defaultPlanPath` is the first entry's exact path, or null when empty.
Enumeration examines at most 4096 immediate directory entries; exceeding this bound
returns unlistable with no partial catalog or default.

Listing reads metadata, never plan content or baselines, and writes no files or Git
state. A listed plan can still fail acquisition. The catalog scopes the menu, not
comparison authority: direct exact-path comparisons outside the selected issue
remain valid under the [comparison access rules](changes.md#comparison-selection).
Changing issue selection or refreshing the catalog does not change an open comparison.

### Read current-issue documents

`GET /issues/current/documents` and HEAD inspect the accepted issue under the
shared access checks. Query parameters return 400 `invalid_request`, other
methods return 405 with `Allow: GET, HEAD`, and alternate issue or document
selectors return 404. Responses use `Cache-Control: no-store`.

A 200 response carries `{status, issue, stale, documents}`. Capture
`issue` (`{id, forgeDirectory}`) and `stale` together once per request. A stale
accepted issue remains readable. Reads use live files without reloading
configuration, invoking Git or writing workspace state.

- `none` (accepted absence) and `unavailable` (initial configuration failure)
  have null `issue` and `documents`.
- `unlistable` retains the selection with null `documents` when its directory
  is missing, inaccessible, unsafe or outside participating repositories.
  The workspace root and participating directories outside the chooser's
  developer scope are allowed.
- `available` carries independent `documents.roadmap` (`IssueRoadmap.md`) and
  `documents.spec` (`IssueSpec.md`) results, even if both files are absent.

Each result includes its exact workspace-relative `path` and a `status` of
`available`, `missing` or `unreadable`. Only `available` includes `content`,
preserving the BOM, line endings and final newline state. Only confirmed
absence of a permitted leaf yields `missing`. An `unreadable` result includes
one `reason` and no partial text.

- `too_large` includes `limitBytes: 1048576` (1 MiB per file). Size takes
  precedence over `binary` (NUL), then `encoding` (invalid UTF-8).
- `unsafe` covers symbolic links and repository boundaries, including vanished
  declarations. `not_regular` covers other non-file targets.
- `unreadable` covers ordinary access failures and changes detected during acquisition.

Unexpected operational failures return a sanitized 500 `internal_error`.

### Inspect hosted server hub

On an explicitly activated host, `GET /server-hub/servers` and HEAD return the
current snapshot; other servers return 404. Queries return 400; other methods return
405 with `Allow: GET, HEAD`. Shared access rules apply, but server-to-server requests
omit Origin. Reads neither start nor wait for probes.

Success returns 200 `{servers: [...]}` in accepted registration order. Items contain
only `id`, `name`, `url` and `availability`:

- `status`: `unknown`, `reachable` or `unavailable`, from the last completed attempt.
- `checkedAt`: ISO timestamp of the last completed attempt, or null.
- `lastReachableAt`: ISO timestamp of the last successful identity probe, or null;
  retained on failure.
- `error`: sanitized diagnostic of at most 320 characters on failure, otherwise null.
- `stale`: true before any completed attempt or when `checkedAt` is over 90 seconds old.
  Initial unknown observations have null timestamps/error.

Availability probes GET `api/workspace` relative to the registered base URL.
Reachable requires a successful JSON workspace identity with string root/name and
a repositories array; this proves neither browser reachability nor agent readiness.
Discard remote identity payloads. Probes preserve base paths, follow no redirects,
send no application credentials, and have a three-second total deadline and 64-KiB
decoded-body limit.

Probes begin after listening and on target changes, with at most four in flight.
Ordinary rounds begin 30 seconds after the prior round settles. Name-only edits
preserve observations; URL changes reset them; removal cancels work. Superseded
results cannot replace current observations.

Missing/empty configuration yields an empty list. Initially invalid registrations
return 503 `{error: {code: "internal_error", message: "Server hub registrations are unavailable; repair configuration and reload"}}`.
Repair plus explicit reload recovers; review remains usable. Hosting and selecting
a hub URL are independent, without relaying or list aggregation.

### Inspect selected server hub

Every workspace server exposes `GET /server-hub/selection` and HEAD. Queries
return 400; other methods return 405 with `Allow: GET, HEAD`. Shared access rules
apply. Reads return an immediate 200 diagnostic snapshot without fetching:

- `source`: `{status: "unconfigured" | "configuration-unavailable" | "selected", url: string | null}`.
  Only selected sources have a URL. Accepted absence means unconfigured, including
  on hosts; initially rejected URL configuration means configuration-unavailable.
- `servers`: the hosted endpoint's ordered registration/availability vocabulary,
  or null before a successful fetch for this source. A successful empty list is `[]`.
- `lastSuccessAt`: canonical ISO timestamp of the consumer's last successful fetch,
  or null before success.
- `error`: current bounded diagnostic, or null. Unavailable configuration has a
  diagnostic; a selected source waiting for its first response MAY have none.
- `stale`: false for unconfigured; true for unavailable configuration, before first
  success, on current fetch failure, or more than 90 seconds after last success.

Unconfigured and configuration-unavailable snapshots have null list/time. A later
fetch failure preserves learned data/time and marks it stale. Effective entry
`availability.stale` is the host's flag OR local-list staleness. Observation times
remain unchanged: the host owns probe-age assessment; the consumer owns cache age
using its own clock, without comparing remote timestamps to local time. Fetch
failure describes the selected source, not unavailable status for each registration.

Selection is explicit everywhere. A host needs its own URL configured to consume
itself; hosted data is never a fallback for absence or fetch failure. Hosting and
consumption can use different lists without relaying, aggregation or self-registration.
Changing or clearing the accepted URL immediately discards prior learned data and
cancels superseded requests. Rejected reloads retain the accepted selection.

A selected consumer GETs `api/server-hub/servers` relative to its accepted base URL,
preserving base paths, omitting Origin and credentials, and refusing redirects.
It fetches after listening and refreshes 30 seconds after each settled attempt,
including failure and empty success; at most one fetch and one timer are owned.
One three-second deadline covers headers and streamed decoded body, limited to
1 MiB. Wrong media type, malformed UTF-8/JSON, non-success HTTP or incompatible
payloads produce fixed diagnostics of at most 320 characters, without remote bodies
or raw transport errors. Inspection and workspace review remain usable throughout.

The whole response is validated before acceptance. Require at most 64 entries with
unique ASCII slug IDs (128 UTF-8 bytes), literal nonblank names (256 bytes), and
normalized HTTP(S) base URLs (2048 bytes raw and normalized) without credentials,
query, fragment, whitespace or backslashes. Duplicate URLs are allowed. Require
all availability fields: known status, boolean stale, nullable canonical ISO
timestamps and nullable error of at most 320 characters. Unknown observations have
null timestamps/error and stale true. Reachable observations have equal nonnull
attempt/success times and null error. Unavailable observations have a nonnull
attempt time and error, with optional prior success time no later than that attempt.
Ignore additional fields; missing or mistyped required fields reject the whole list.

## Operations

### Workspace context

#### Read workspace context

`GET /workspace` returns the startup snapshot, replaced only on restart:

```json
{
  "workspace": { "root": "/absolute/canonical/checkout", "name": "Example workspace" },
  "repositories": [
    { "path": ".", "status": "available", "gitRoot": "/absolute/canonical/git-root" },
    { "path": "tools/optional-checkout", "status": "missing" }
  ]
}
```

`name` is authored nonempty YAML `display_name` preserved exactly, otherwise the
canonical root's basename (or root itself). Clients MUST render it as literal text.
Repositories retain declaration order; `path` is `.` or a normalized
workspace-relative ID. Available repositories include canonical absolute `gitRoot`
(possibly above the workspace for `.`); missing ones omit it. Responses omit
configuration internals/environment values. Requests neither select workspaces nor
reload/discover participation.

### Workspace changes

All change operations use the shared [comparison, ownership and observation contract](changes.md).

#### List workspace changes

`GET /changes` returns `{codebases, changes: [...]}` for working changes. Each change
has:

| Field | Meaning |
| --- | --- |
| `repo` | Declared repository ID from workspace identity. |
| `path` | Current path, or previous path for deletion. |
| `kind` | `added`, `modified`, `deleted`, `renamed`; type changes become modified, defensive copies become added. |
| `from` | Previous path, required only for renamed. |
| `codebases` | Unique present-side owner root keys; empty is valid. |

Empty success is `{ "codebases": {}, "changes": [] }`. Listing acquires complete
statistics before projection; acquisition failures return `internal_error` although
counts are omitted. This projection runs no handlers and omits hierarchy, totals
and review metadata; use the analyzed tree for structural meaning.

#### Analyze workspace changes

`GET /changes/analysis` accepts the shared [comparison selection](changes.md#comparison-selection)
query and returns `{root: ".", nodes, codebases, handlers, guidance}`:
a path-indexed review tree with side identities, line statistics and totals, Markdown
character deltas, and handler annotations. Refused synthetic entries appear as
diagnostics beside valid nodes; genuine analysis failures return no partial result.
Historical analysis includes the resolved comparison pin. The
[historical comparison contract](changes.md#historical-comparisons) defines those identities.

The [analysis contract](analysis.md) defines the node fields, guidance and failures.

#### Read file diff

`GET /changes/file?path=<canonical-change-path>[&context=3|all]` selects a change
from retained or newly acquired discovery and returns reconciled sides, statistics, ownership, baseline
and a kind-specific patch result. Default `context=3` returns three unchanged lines
around hunks; `all` supplies complete represented context for expansion. An
unchanged/disappeared working selection has kind `not_changed`; refused synthetic
entries return `unavailable`. Historical results include the pin used for the read,
including on `not_changed`. Operation failures return no partial success.

Analysis and file reads share [comparison selection](changes.md#comparison-selection).
Malformed selections return 400, forbidden access returns 403, unavailable selected
plans return 500 and recoverable historical refusals return 503.

The [file-diff contract](changes.md#read-file-diff) owns query validation, response
fields, payload semantics and limits.

#### Resolve a GitLab merge request link

`GET /changes/gitlab-mr/resolve?url=<link>` and HEAD map a pasted GitLab URL to
one declared repository and MR IID. Follow the [GitLab MR contract](changes.md#gitlab-merge-requests)
for link syntax, recoverable failures, exact pinned review and storage effects.

#### Resolve a GitLab commit link

`GET /changes/git-commits/resolve?url=<link>` and HEAD map a pasted GitLab commit
URL to one declared repository and single-commit selection without fetching from
remote. Follow the [local Git commit contract](changes.md#local-git-commits) for
link syntax and recoverable failures.

## Future capabilities

Directory listing, arbitrary path-to-codebase lookup, review checkpoints/progress,
agent interaction and workspace actions remain future contracts. Directory listing
is intended to return immediate tracked/non-ignored children (workspace root
default), including required ancestor directories across participants and excluding
Git internals; links are identified without traversal. Display
hiding/expansion/copying are client concerns.
