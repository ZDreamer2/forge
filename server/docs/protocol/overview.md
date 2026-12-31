# Workspace Server API

Contract for the server-owned workspace interface, independent of runtime support
or release status. Paths are relative to `/api`; HTTP schemas are independent of
workspace-authoring types and renderer models. Companion contracts own detailed
[current-issue operations](issues.md), [server-hub operations](server-hub.md),
[change and file semantics](changes.md) and [analysis semantics](analysis.md).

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

## Operations

### Local configuration

#### Reload local configuration

`POST /configuration/reload` requires `Content-Type: application/json` (optional
charset allowed), no query parameters and an empty JSON object `{}` of at most
1024 bytes including whitespace. Invalid requests return 400 before reload; other
methods return 405 with `Allow: POST`.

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

Concurrent reloads serialize without waiting for hub probes or selected-hub
fetches. Reload cannot toggle hosting, edit configuration files or write
current-issue selection. Workspace registries, guidance selection, extensions,
repositories, ports, GitLab origin and credential, the chooser's developer
directory and service installation are startup-only settings. Follow
[server-hub reload reconciliation](server-hub.md#reload-reconciliation) and
[current-issue staleness](issues.md#inspect-current-issue) for concern-specific
effects.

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

#### Read local workspace agents

`GET /workspace/agents` and HEAD return 200 with `Cache-Control: no-store`.
Any query parameter (including `refresh`) returns 400 `invalid_request`;
other methods return 405 with `Allow: GET, HEAD`. Unknown subpaths return 404.
`observedAt` is the UTC ISO timestamp at observation completion.

- `{status: "available", observedAt, coreId, agents}`: exactly one Herdr App
  space's original folder matches this checkout. Only this status can establish
  an empty list. Each `{address, tabId, tabName, kind, state}` describes a live
  local terminal in native tab and pane order, once per address. `tabName`
  falls back to the one-based tab number; `kind` is the reported app or `null`.
  Render both as literal text. `state` is current OSC 7501 activity: `idle`,
  `working`, `blocked`, `done` or `error`. Missing terminals, conflicting labels
  and historical reports alone do not qualify. Identify a terminal by `coreId`
  and `address`, not its tab or position. Discovery does not authorize actions.
- `{status, observedAt, diagnostic}`: fixed explanatory text and one of
  `core_unavailable` (connection, protocol or budget failure),
  `metadata_unavailable` (missing or unusable layout or uncertain match),
  `no_match` (no matching folder) or `ambiguous_match` (multiple matches).

Reads share one scan and reuse completed results for one second. A three-second
budget expiry returns uncached `core_unavailable`, as do reads blocked by an
abandoned filesystem operation. Reads never launch a core, query peers, reload
configuration or run Git.

#### Send a local agent message

`POST /workspace/agents/send` requires `Content-Type: application/json`, no
query parameters and exactly `{coreId, address, text}` (strings, 512 KiB body
limit). Use the local discovery identity unchanged: nonblank, at most 256 UTF-16
code units each, no control characters or `/` in the address. All strings must
be well-formed Unicode. `text` must be nonblank, without NUL and at most 256 KiB
in UTF-8. Invalid requests return 400 `invalid_request`; other methods return
405 with `Allow: POST`. Responses use `Cache-Control: no-store`.

Forge rechecks the core, workspace and agent on a fresh connection within three
seconds. There is no peer relay. HTTP 200 returns one of:

- `{status: "accepted", coreId, address, tabName}`: core confirmed submission,
  not that a turn started or finished. Render the fresh tab name as literal text.
- `{status: "rejected", reason, diagnostic}`: no dispatch or an explicit
  pre-delivery refusal. Reasons are the four local discovery failures above,
  `recipient_unavailable`, `blocked` or `refused`.
- `{status: "uncertain", diagnostic}`: delivery cannot be ruled out. Core can
  defer a paste while the user is typing. The separate 75-second send deadline
  is not proof of cancellation.

If interrupted without a definitive response, retain the text and check the
terminal before resending. There is no deduplication or automatic retry.

#### Read cross-workspace agents

`GET /workspaces/agents` and HEAD follow the [local agent endpoint](#read-local-workspace-agents)
for methods, query rejection and caching. The 200 response contains:

- `current`: the local `WorkspaceAgents` observation, even without a hub or
  self-registration.
- `servers`: `null` without a learned selected-hub list, otherwise the ordered
  registrations (possibly empty). Each `{id, name, url}` includes either
  `{status: "available", observation, error: null}` with a local-shaped
  observation, or `{status: "unavailable", observation: null, error}` with a
  sanitized diagnostic of at most 320 characters.

An available entry means Forge obtained a valid observation, **not** that
Herdr discovery succeeded. Inspect `observation.status` before interpreting
agent activity. Self entries reuse `current`; aliases share one read per URL.
A missing endpoint, invalid response or deadline affects only that peer.
This request neither reads summaries nor refreshes hub state. Read
`/server-hub/selection` separately for reachability and list freshness.

#### Read local workspace summary

`GET /workspace/summary` and HEAD return 200 with `Cache-Control: no-store`
and `{currentIssue, outgoingCommits}`. The sole optional query is `?refresh=1`;
reject unknown keys, duplicates and other values with 400. Other methods return
405 with `Allow: GET, HEAD`.

`currentIssue` is the [current issue context](issues.md#inspect-current-issue)
read from accepted server memory once the Git read completes. Only
`outgoingCommits` is cached:

- `observedAt`: UTC ISO timestamp at scan completion.
- `repositories`: startup-available declarations only, in declaration order.
  Each result uses its declared `path`, not a canonical Git root.
  - `{path, status: "available", count, base}`: nonnegative integer count of
    commits reachable from HEAD but not the base. Use `"upstream"` when configured;
    otherwise try `"origin-head"`, `"origin-master"`, `"origin-main"` in order
    from local remote-tracking refs.
  - `{path, status: "unavailable", reason}`: `"broken_upstream"` (configured but
    unresolved; never substitute a fallback), `"no_base"`, `"unborn_head"`, or
    `"unavailable"` for other failures, including a lost checkout or timeout.
- `max`: largest known count, `null` if all participating repositories failed,
  or `0` for an empty participant list. Inspect entries for partial failures even
  when `max` is zero.

Normal reads share in-flight work or reuse observations younger than 15 seconds.
Refresh forces a scan started after the request, coalescing queued refreshes.
The 15-second scan budget can yield an uncached partial result. Reads never
contact peers, fetch, inspect working-tree changes or reload configuration.

#### Read workspace summaries

`GET /workspaces/summaries` and HEAD follow the [local summary](#read-local-workspace-summary)
query, method and cache rules. `?refresh=1` forces only the active server's Git
scan. The 200 response is `{current, servers}`:

- `current`: the active workspace's local summary, even without a hub or matching
  registration. Its issue is read after local and peer observations settle.
- `servers`: `null` without a learned selected-hub list, otherwise an array in
  registration order (possibly empty). Each `{id, name, url}` adds either
  `{status: "available", summary, error: null}` with the same local summary shape,
  or `{status: "unavailable", summary: null, error}` with a sanitized diagnostic
  of at most 320 characters. Matching self URLs reuse `current`; duplicate URLs
  share one read. No synthetic registration is added.

A missing endpoint, malformed response or expired peer budget affects only the
corresponding entries. Issue staleness and repository failures are independent
of summary availability. Read `/server-hub/selection` separately for registration
freshness and reachability; summary reads neither refresh nor update them.

### Current issue

All `/issues/*` operations follow the [current-issue contract](issues.md). They
return `Cache-Control: no-store`, reject query parameters with 400 and return 404
for alternate issue or document selectors. `issue` and `stale` are captured
together from accepted server memory without reloading configuration.

- `GET/HEAD /issues/current`: inspect accepted `{status, issue, stale}` context
  without disk rereads, tracker lookups or validation.
- `GET/HEAD /issues/choices` and `PUT /issues/current`: list eligible immediate
  directories under `plans/{developer}` and revalidate/save one exact
  `{forgeDirectory}` selection.
- `GET/HEAD /issues/current/chunk-plans`: list a bounded read-only metadata
  catalog of immediate `{NN}-{Name}/ChunkPlan.md` files; scopes the menu without
  restricting [comparison access rules](changes.md#comparison-selection).
- `GET/HEAD /issues/current/documents`: read live `IssueRoadmap.md` and
  `IssueSpec.md` under the selected issue with independent per-file status and
  size/safety limits. Available roadmaps include the server-validated tree or
  source-line diagnostics alongside the original Markdown.

### Server hub

All `/server-hub/*` operations follow the [server-hub contract](server-hub.md).
Hosting and consuming a hub are independent, without relaying, list aggregation
or self-registration. Inspection endpoints reject query parameters with 400 and
return immediate snapshots without starting or waiting for network work.

- `GET/HEAD /server-hub/servers`: exposed only on an explicitly activated host
  (404 elsewhere); returns accepted registrations and background `api/workspace`
  probe availability, or 503 when initial registrations are invalid.
- `GET/HEAD /server-hub/selection`: exposed on every server; returns the selected
  hub source, validated learned list, last-success timestamp and separate
  host/local staleness.

### Remote window navigation

Remote-window endpoints let an external desktop host (such as a Herdr mod) reuse
one dedicated browser window without spawning duplicate tabs. Both apply the shared
loopback access checks and return `Cache-Control: no-store`.

- `GET /remote-window/events?window=<id>`: same-origin SSE stream (`Allow: GET`;
  `HEAD` and other methods return 405) for an open controlled browser window on
  `window` (`^[a-z0-9][a-z0-9_-]{0,31}$`). Rejects missing, extra or duplicate
  query parameters with 400. Emits `event: navigate` payloads `{url}` when
  navigation is delivered.
- `POST /remote-window/navigate`: requires `Content-Type: application/json`, no query
  parameters and a JSON object of at most 4096 bytes containing only `window`,
  `url` (restricted to `http://127.0.0.1:<port>/` with optional query/hash, no
  credentials, backslashes or control characters, at most 4096 bytes) and optional
  boolean `relay` (`Allow: POST`). Returns `200 {delivered: boolean}`. Delivers to
  local subscribers first; when `relay` is not `false`, relays server-to-server
  with `relay: false` across known loopback hub peers until delivered.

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
byte sizes, and handler annotations. Refused synthetic entries appear as
diagnostics beside valid nodes; genuine analysis failures return no partial result.
Historical analysis includes the resolved comparison pin defined in the
[historical comparison contract](changes.md#historical-comparisons).

The [analysis contract](analysis.md) defines the node fields, guidance and failures.

#### Read file diff

`GET /changes/file?path=<canonical-change-path>[&context=3|all]` accepts the shared
[comparison selection](changes.md#comparison-selection) query, selects a change
from retained or newly acquired discovery, and returns reconciled sides, statistics,
ownership, baseline and a kind-specific patch result (`text`, `metadata_only`,
`unsupported`, `not_changed` or synthetic `unavailable`). Historical results include
the pin used for the read. Malformed selections return 400, forbidden access returns
403, unavailable selected plans return 500 and recoverable historical refusals return
503. The [file-diff contract](changes.md#read-file-diff) owns query validation,
response fields, payload semantics and limits.

#### Read full file content

`GET /changes/file/content?path=<canonical-change-path>` shares comparison selection,
discovery reuse, historical pin identity and read-only guarantees with file diffs,
returning bounded full-file UTF-8 text (`text`) or `unsupported`. Follow the
[full-file content contract](changes.md#read-full-file-content) for fields and limits.

#### Resolve a GitLab merge request link

`GET /changes/gitlab-mr/resolve?url=<link>` and HEAD map a pasted GitLab URL to
one declared repository and MR IID. Follow the [GitLab MR contract](changes.md#gitlab-merge-requests)
for link syntax, recoverable failures, exact pinned review and storage effects.

#### Submit a GitLab merge request review

`POST /changes/gitlab-mr/review` publishes comments to GitLab and can mark the MR
as draft or approve the reviewed head. Follow the [MR review contract](changes.md#submit-a-gitlab-merge-request-review)
for request fields, position fallbacks and how to handle uncertain delivery or a
failed action after publication.

#### Resolve a GitLab commit link

`GET /changes/git-commits/resolve?url=<link>` and HEAD map a pasted GitLab commit
URL to one declared repository and single-commit selection without fetching from
remote. Follow the [local Git commit contract](changes.md#local-git-commits) for
link syntax and recoverable failures.

## Future capabilities

Directory listing, arbitrary path-to-codebase lookup, review checkpoints/progress,
agent observation streams and workspace actions remain future contracts. Directory listing
is intended to return immediate tracked/non-ignored children (workspace root
default), including required ancestor directories across participants and excluding
Git internals; links are identified without traversal. Display
hiding/expansion/copying are client concerns.
