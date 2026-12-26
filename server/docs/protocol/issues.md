# Current issue API

Detailed contract for `/issues/*` inspection, selection, ChunkPlan listing and
document reads. Use with the [Workspace Server API](overview.md), which owns
shared HTTP access/failures and `POST /configuration/reload`, and
[workspace changes](changes.md), which owns comparison path grammar and
comparison access rules. Paths are relative to `/api`.

All endpoints in this contract apply the shared access checks, return
`Cache-Control: no-store`, reject query parameters with 400 `invalid_request`,
return 405 with `Allow` for unsupported methods, return 404 for alternate issue
or document selectors (including `/current-issue`), and return sanitized 500
`internal_error` on unexpected operational failures. Endpoints returning `issue`
and `stale` capture them together once per request from accepted server memory
without reloading configuration; stale accepted selections remain readable and
listable.

## Inspect current issue

`GET /issues/current` and HEAD (`Allow: GET, HEAD, PUT`) return 200
`{status, issue, stale}`:

- `status: "selected"`: `issue` is `{id: string | null, forgeDirectory: string}`.
  `id` is the leading basename decimal number followed by `-` or the end of the
  name, preserving leading zeroes; nonmatching names have `id: null`.
  `forgeDirectory` is workspace-relative inside the workspace (`.` for its root),
  otherwise absolute.
- `status: "none"`: accepted absence, with `issue: null`.
- `status: "unavailable"`: selection has never been accepted, with `issue: null`
  and `stale: true`.
- Selected or absent context has `stale: true` after a rejected current-issue
  reload retained its accepted value. A successful reload or successful
  programmatic selection write clears staleness.

Reads expose accepted selection without rereading disk, looking up external
trackers, parsing `IssueSpec.md`, validating existence or writing state. Explicit
`POST /configuration/reload` rereads local configuration; inspect afterward for
the result. Rejection of other concerns does not prevent valid issue context from
updating. Responses omit configuration sources, diagnostics and unrelated state.
Selection denotes intended work, not verified issue existence.

## List and select issue directories

`GET /issues/choices` and HEAD (`Allow: GET, HEAD`) return 200
`{status, plansDirectory, entries}`:

- `status: "available"`: the server enumerated its configured `plans/{developer}`
  successfully, including an empty list.
- `status: "unavailable"`: the developer scope is unconfigured, unusable or
  exceeds the 4096 immediate-entry limit. Returns empty `entries`; `plansDirectory`
  is the exact workspace-relative scope if known, otherwise `null`.

Each entry is `{forgeDirectory: string}`: immediate ordinary directories sorted
by exact path ascending. Eligibility uses the literal workspace-relative path
grammar for [ChunkPlan comparison paths](changes.md#comparison-selection), with
exactly one child segment below the configured scope, excluding files, symlinks
and symlink ancestors. Issue naming and `IssueSpec.md` presence have no role.
Choices describe workspace-contained directory metadata; catalogs and comparisons
apply their own repository participation rules.

`PUT /issues/current` (`Allow: GET, HEAD, PUT`) requires
`Content-Type: application/json` (optional charset) and only
`{forgeDirectory: string}`, limited to 4096 bytes including whitespace. The
server revalidates the exact target on each request. A 400 confirms rejection
before state replacement. A successful write returns 200 with the current-context
shape (`{status, issue, stale}`) for the accepted selection and updates saved
current-issue state without changing other accepted configuration values.

A lost response or 500 can leave the outcome unconfirmed. Retry the same path, or
reload local configuration and read current context to recover.

## List current-issue ChunkPlans

`GET /issues/current/chunk-plans` and HEAD (`Allow: GET, HEAD`) return a bounded,
read-only catalog: 200 `{status, issue, stale, entries, defaultPlanPath}`:

- `status: "available"`: a successful list, including empty `entries`.
- `status: "none"`: accepted absence, with `issue: null`.
- `status: "unavailable"`: initially unavailable selection configuration, with
  `issue: null` and `stale: true`.
- `status: "unlistable"`: a selected issue cannot be safely enumerated, including
  missing/non-directory or outside-workspace selections and exceeded entry bounds.

Non-available states return empty `entries` and `defaultPlanPath: null`.
Unexpected operational errors return 500 rather than an empty successful list.

Only immediate conventional `{NN}-{Name}/ChunkPlan.md` ordinary files under the
selected issue participate, with at least two decimal digits. Symlinks, Git
internals, excluded repositories, missing plan leaves and unsafe candidates are
omitted. Each entry carries its exact workspace-relative `planPath`, original
digit label `chunkNumber` and chunk directory suffix `name`. Entries sort by
numeric chunk number descending without precision loss, then ascending exact
`planPath`; mtime has no role. `defaultPlanPath` is the first entry's `planPath`,
or `null` when empty. Enumeration inspects at most 4096 immediate directory
entries; exceeding this returns `unlistable` with no partial catalog or default.

Listing reads metadata only (never plan content or baselines) and writes no files
or Git state. A listed plan can still fail acquisition. The catalog scopes the
menu, not comparison authority: direct exact-path comparisons outside the
selected issue remain valid under the
[comparison access rules](changes.md#comparison-selection). Changing issue
selection or refreshing the catalog does not change an open comparison.

## Read current-issue documents

`GET /issues/current/documents` and HEAD (`Allow: GET, HEAD`) return 200
`{status, issue, stale, documents}`. Reads use live files without invoking Git
or writing workspace state.

- `none` (accepted absence) and `unavailable` (initial configuration failure)
  have null `issue` and `documents`.
- `unlistable` retains `issue` with null `documents` when the issue directory is
  missing, inaccessible, unsafe or outside participating repositories. The
  workspace root and participating directories outside the chooser's developer
  scope are allowed.
- `available` carries independent `documents.roadmap` (`IssueRoadmap.md`) and
  `documents.spec` (`IssueSpec.md`) results, even if both files are absent.

Each result includes its exact workspace-relative `path` and a `status` of
`available`, `missing` or `unreadable`. Only `available` includes `content`,
preserving the BOM, line endings and final newline state. Only confirmed absence
of a permitted leaf yields `missing`. An `unreadable` result includes one
`reason` and no partial text:

- `too_large` includes `limitBytes: 1048576` (1 MiB per file). Precedence:
  `too_large`, then `binary` (NUL), then `encoding` (invalid UTF-8).
- `unsafe` covers symlinks and repository boundaries, including vanished
  declarations; `not_regular` covers other non-file targets.
- `unreadable` covers ordinary access failures and changes detected during
  acquisition.

### Roadmap structure

Only an `available` roadmap includes `structure`. Validation never changes
`content`, the file's availability or the spec result. Use the server's
interpretation rather than inferring structure or completion from the catalog.

- `{status: "invalid", diagnostics}`: one to 50 `{line, message}` entries in
  source order, no partial tree. The absence of chunks is reported at line 1,
  even for an empty document.
- `{status: "valid", intro, items}`: `intro` is an array of introductory
  paragraphs, `items` an array of groups and chunks. All arrays preserve
  authored order. Each node's `line` is its opening bullet's one-based source
  line. Diagnostics use the same numbering; CRLF, LF and CR each count once.

| Node | Fields | Children |
| --- | --- | --- |
| Group | `{kind: "group", title, line, children}` | Groups, chunks and details interleaved; at least one descendant chunk |
| Chunk | `{kind: "chunk", number, status, title, line, details}` | Details only |
| Detail | `{kind: "detail", text, line, children}` | Details only |

Child collections are arrays, empty when absent. After an optional leading
`#` heading and introductory paragraphs, the roadmap is one `-` list up to
32 levels deep. Indentation defines nesting; unprefixed child bullets are
details. Wrapped lines continue an item when indented to at least its content
column without an intervening blank line. Other block structures such as
tables, fenced code and checklists are invalid.

`Group: title` and `Chunk N: title` require nonempty titles. Chunk numbers are
unique positive safe decimal integers without leading zeroes; gaps and
out-of-order numbers are valid. A chunk is `done` only with one exact `(DONE)`
after the number before `:`, or at the end of the title before any navigation
suffix. Otherwise it is `planned`. Other pre-colon markers, repeated markers,
recognized status suffixes such as `(WIP)` and group statuses are invalid.
Ordinary parenthetical qualifiers remain part of the title.

Each intro paragraph, `title` and `text` is a single inline Markdown string.
Soft wraps become spaces; inline links and images retain their labels or alt
text instead of destinations. The tree omits separated trailing navigation
references on chunk titles and reference-only details with no descriptive
children. For example, `01-Setup/` or a plan link alone adds no detail, but a
descriptive link to a rule keeps its label. Read `content` for all references.
