---
edit-only-context: AI_DOC_PLUGIN/Formats/BaseDoc/BaseDoc.format.md
---

# Forge UI architecture

The standalone React application owns browser presentation and frontend data
access. [Application architecture](../../docs/architecture.md) owns the server/UI
authority boundary; [build guidance](forge/on-build.md) owns tooling and acceptance;
[UI prototype specifications](../prototype/UiSpec.md) own presentation and interaction
requirements.

## UI ownership

### Routing, persistence and workspace resume

- `App.tsx` owns providers and router integration; `Routes/` validates addresses and
  passes selection and navigation through `WorkspaceShell`'s public interface. The
  URL addresses either an Issue document or a typed comparison (Working Changes at
  `/`, exact-path ChunkPlan, declared repository and MR IID, or declared repository,
  mode and exact requested commits) with an optional literal Git path, plus optional
  host presentation parameters (`?window=<id>` for remote-window SSE navigation
  and `?sidebar=hidden` to hide the workspace sidebar). Invalid, duplicate or mixed
  parameters stay invalid without falling back to Working Changes; history and direct
  links always override remembered selections.
- `WorkspaceShell` persists last location, Issue document and up to 50 recent
  comparison selections per canonical `workspace.root` in origin localStorage
  (retaining failed writes for the current mount). If Refresh observes another
  checkout root, persistence suspends until page reload.
- Cross-workspace links (`WorkspaceSidebar`, `WorkspaceSwitcher`, `QuickOpen`) target `/?resume=1`,
  preserving active host parameters (`window`, `sidebar=hidden`). The destination
  awaits workspace identity before reading storage or loading a comparison, then
  replaces history with the saved address (default `/`, retaining active host
  parameters). Clicking the current workspace keeps a valid view in place unless
  checkout identity changed, which reloads the destination. In remote-window mode,
  `useRemoteWindowNavigation` sets the `Forge [<id>]` window title, subscribes to
  `/api/remote-window/events?window=<id>`, and routes incoming loopback targets
  through the router (same-origin) or full navigation (cross-origin) while preserving
  active host parameters.

### Component and data ownership

`ui/src/Components/WorkspaceShell/` owns the workspace experience. Data access stays
local to this feature; external consumers enter through its public interfaces.

Components:

| Owner | Responsibility |
| --- | --- |
| WorkspaceShell | Composes global chrome, QuickOpen, dialogs, notices and sibling destinations `ChangesReview` and `IssueView`; owns navigation, review lifetime, rail preferences and coordinated Refresh |
| WorkspaceSidebar | Sidebar and header workspace switcher, hub-ordered destinations, issue/outgoing details, activity marks and Agents list |
| WorkspaceNotices | Dismissible floating stack for persistence, citation, clipboard and submission feedback across views |
| QuickOpen | Filters views and registered workspaces via `WorkspaceSidebarApi` |
| CurrentIssue | Active server's issue directory, absent/unavailable/stale state and chooser UI |
| ComparisonPicker | Comparison bar above review panes, plan catalog and MR/Commits dialogs |
| IssueView | Server-driven roadmap Schema, document switching, diagnostic jumps, header-agreement gating, link routing and recovery |
| MarkdownPreview | Shared read-only Markdown (`react-markdown`, `remark-gfm`, `remark-frontmatter`) and Shiki highlighting, optional source-line annotations and non-interactive `InlineMarkdown`; caller routes workspace links |
| ChangesReview | Owns Changes layout, filters, signal inspection/reveal, path copy and the navigator, viewer and `SignalSummary`. The shell mounts `ChangesReviewScope` above both destinations and `ReviewDialog` so viewer state, filters, counters and divider preferences survive view switches without storage |
| ChangesNavigator | Controlled filters, workspace-relative tree projection, expansion/reveal lifecycle and comparison status/diagnostics |
| SelectionViewer | Canonical subject metadata, matrix, no-selection orientation and owned `FolderContext`, `PathHeader`, `SignalDetails` and `FileDiff` |
| ChangesSummary | File and line counters shared by `ChangesNavigator` and its tree |
| SignalSummary | Shared warning/notice indicators and complete tooltip lists |

Owned DataLibs (`WorkspaceShell/Lib/`):

| Owner | Responsibility |
| --- | --- |
| WorkspaceData | Workspace identity and repository-context reads, independent retry and freshness |
| ReviewDraftData | Workspace-lifetime local and per-MR drafts, anchor matching, grouped export, local and GitLab submission and single-tab persistence |
| WorkspaceAgentsData | Workspace discovery, passive local recipient observation and one-shot local submission |
| LocalConfigurationData | Serialized reload/issue-write admission, per-concern reconciliation and freshness |
| CurrentIssueData | Accepted current-issue reads, fresh chooser reads and acknowledged writes |
| ChunkPlansData | Current-issue catalog reads with captured issue identity, cancellation and retirement |
| IssueDocumentsData | Lazy roadmap/spec reads and cache reconciliation on reload and issue selection |
| ChangeSetData | MR/commit link resolution, analysis, short/complete patch reads, full-file reads and comparison refresh |
| ServerHubData | Selected hub inspection shared by the shell, sidebar and Quick Open; `LocalConfigurationData` refreshes it directly on reload |
| WorkspaceSummariesData | Active/peer summary polling and external active-issue forwarding to `CurrentIssueData` |

`WorkspaceShell` docks collapsible `WorkspaceSidebar` left of `main` and mounts
`ComparisonPicker` between header and `main`; sidebar and tree preferred widths
persist independently and clamp without overwriting. `WorkspaceNavigationScope`
shares one destination list and one set of summary and agent polling observers
between the sidebar and the header's `WorkspaceSwitcher`. The first current
registration names the switcher; the checkout name is its fallback. Collapsing
the sidebar or omitting it and its toggles with `?sidebar=hidden` leaves the
switcher, polling, Refresh and Quick Open available.

## Data and derived state

### Query policy and Refresh coordination

- All DataLibs share one `QueryClient` with a manual/offline read policy (no refresh
  on navigation, focus or reconnect). `WorkspaceShell` coordinates `WorkspaceData`
  and `ChangeSetData` refreshes directly rather than maintaining a second cache or
  controller.
- Explicit workspace Refresh runs three independent paths: local configuration reload
  (followed independently by current-issue, selected-hub inspection and catalog
  reads), workspace identity, and active comparison analysis/patch. Configuration
  and comparison failures do not block each other.

- `LocalConfigurationData` admits at most one reload or issue write per `QueryClient`
  across remounts, holding admission through required reconciliation (a save's
  catalog reread may finish separately) and reconciling after acknowledgement or
  transport failure even after unmount:
  - Reload retires pre-reload catalog reads without waiting for issue or hub reads,
    retains the typed per-concern reload response after dependent reads settle, and
    leaves follow-up failures with their reads.
  - Transport failure retains prior data as stale while keeping initial absence
    distinct from unavailability. Only a successful reload or issue write establishes
    issue/catalog freshness (not catalog or document retries); hub freshness follows
    its own reload concern.

- See [workspace navigation integration](../prototype/WorkspaceNavigation.md#initial-production-integration)
  for hub status presentation and snapshot limitations.

### Current issue and document reads

- `CurrentIssueData` fetches a fresh chooser list per opening, applies acknowledged
  saves even after unmount, retires superseded work and has `ChunkPlansData` retire
  mismatched rows and reread the catalog. Post-ack catalog failures stay in the
  catalog; issue writes leave the active comparison, selected file and URL unchanged.
- Only `IssueView` subscribes to `IssueDocumentsData`. Reload and issue selection
  refresh active documents and invalidate inactive snapshots (interrupted refreshes
  resume on next visit); Refresh in Issue leaves cached comparisons untouched.
  `IssueView` withholds content when header and documents disagree on issue identity,
  routes workspace links only to exact sibling documents and valid ChunkPlans, and
  renders embedded images as text to avoid implicit requests.
- The [documents API](../../server/docs/protocol/issues.md#roadmap-structure) owns
  roadmap structure, completion and reference filtering. Valid roadmaps default to
  Schema, with static group context and independently expandable chunk details.
  The document path scopes the reading mode and open chunk numbers: switching to
  Markdown and back or refreshing the same valid roadmap preserves disclosures.
  Invalid roadmaps have no Schema. `IssueView` matches diagnostics to rendered
  Markdown source ranges for highlighting and focus, keeping unmatched messages
  readable without jump controls. Specification always uses ordinary Markdown.

### Background polling

- `WorkspaceSummariesData` polls visible tabs (30s), requests a fresh local Git scan
  on Refresh and patches the active summary with an ordinary read on acknowledged
  issue writes, without waiting for peers. External active-issue changes update the
  settled header, catalog and documents without reloading configuration or
  retargeting comparisons; local writes take precedence over overlapping
  observations, and failures stay independent of hub reachability.
- `WorkspaceNavigationScope` uses `WorkspaceAgentsData` to poll local discovery (2s) and
  cross-workspace aggregate activity (5s) in visible tabs independently of Refresh,
  hub inspection and summaries so slow peers cannot delay local data. Aggregate
  `current` replaces local data only when absent or `observedAt` is strictly newer.
  `WorkspaceSidebar` resolves every self URL to that single observation, matches peer
  marks by registration ID and URL, and drives the Agents list directly from
  discovery results so stale hub snapshots neither hide agents nor invent navigation
  targets.

### Derived analysis and tree projection

- Shared pure review analysis derives canonical selection subjects and count scopes
  from server facts without rendered hierarchy or expansion. `ChangesNavigator`
  alone projects the workspace-relative tree, pruning branches without matching
  changes (including repository roots).
- Canonical subjects retain empty, unavailable and filtered repositories for direct
  selection, plus identity-only guide roots from `FolderContext` (no navigator rows,
  counts or side ownership). Pre-analysis repository placeholders distinguish unknown
  changes from an analyzed empty tree.
- Filtering, omission or collapse never removes `SelectionViewer` access to a
  selected subject. Tree counts and selection summaries share one own-entry counter;
  derived analysis and projections are reused across layout and clipboard updates.

## Selected-entry presentation

- `SelectionViewer` composes the canonical subject, secondary metadata, signals and
  owned `FileDiff`. Structural folders and repository placeholders issue no file
  reads; an own changed entry with children still has a diff.
- Signal sources combine direct server annotations and canonical child links
  (including nested repositories and filtered entries). Inclusive server counts
  govern indicator presence; direct annotations govern per-severity strength. A
  shared traversal index stores each attributed message once and derives per-subject
  lists on demand; identity-only placeholders never create signal membership.
- `ChangesReview` coordinates signal inspection, source navigation and explicit
  reveal through pane public props as transient request occurrences rather than
  selection records or history entries. Each pane consumes an occurrence once when
  its target resolves; newer commands and unrelated navigation invalidate pending
  work.
- `SelectionViewer` owns signal disclosure lifetime (sourced from accepted analysis,
  retained while pending and marked stale on failure, resetting when the last signal
  disappears). Navigator address resolution and explicit reveal have separate
  lifetimes so a topology-only Refresh does not reopen manually collapsed ancestors.
- `FolderContext` renders server-resolved guidance per the
  [analysis API contract](../../server/docs/protocol/analysis.md) without inferring
  side ownership for identity-only guide roots. `PathHeader` owns prefix activation
  and native text selection; `ChangesReview` owns clipboard writes and reports failures
  to the shell for the active comparison. See [change review](../prototype/ChangeReview.md) for presentation and
  interaction requirements.

## Selected-file observations

### Patch reads and Refresh

- `ChangeSetData` owns comparison/path/context query identity and the manual/offline
  read policy. Selection acquires a fresh short observation; leaving cancels
  in-flight reads and releases inactive patch data. Filters, signals and view mode
  do not change file request identity.
- Inline hunk-separator expansion and jumps to omitted citations request complete
  context, hydrating the active renderer session in place. Any new short
  request or coordinated Refresh retires complete context (even when a failed short
  reload retains stale content); expansion resumes only after a successful short
  read.
- Coordinated Refresh settles analysis before reloading the current short reader;
  accepted analysis decides whether the path remains changed (including after a file
  switch during Refresh). Failed analysis still allows patch retry against retained
  analysis; workspace-context retry stays independent.

### FileDiff session, hydration and Pierre

- `FileDiff` restores the file and Markdown modes from origin localStorage on
  mount and saves only explicit choices. Both apply across selections and
  comparisons, even when storage is blocked.
- `FileDiff` owns observation-local parser models, context compatibility,
  full-file viewing (Pierre `File` for
  code/raw Markdown; `MarkdownPreview` for rendered Markdown) and local recovery.
  Query cache holds renderer-neutral API responses; mutable Pierre models stay
  inside `FileDiff`.
- `FileDiff`'s private presentation session accepts complete observations once and
  keeps short, hydrated, incompatible, refused and failed states mutually exclusive
  (no parallel lifecycle flags; the header control shares only that scope).
  Incompatibility persists across complete-context retirement and failed reloads
  until a successful short replacement mounts a new session.
- Hydration compatibility checks any historical pin, canonical side and baseline
  identity, changed-block coordinates, payload and EOF, and represented short
  context lines against reconstructed full sides (hunk merging alone stays
  compatible); mismatch keeps the short diff and offers Reload file.
- Accepted analysis pin governs every successful short historical result (including
  no-change); a missing or differing pin withholds content toward workspace Refresh,
  while failed reads may retain a matching stale patch. File responses own displayed
  sides, modes, ownership and baseline; analysis owns canonical tree, signals and
  totals, labeling older summary disagreements toward Refresh.
- HTTP failures and refusals keep a compatible short diff usable. Parser, renderer
  and async highlight failures stay file-local, report once to the console
  destination and offer a plain-patch fallback while metadata, signals and tree stay
  usable. Pierre renders read-only Shadow DOM with bundled Shiki JS and the fixed
  light theme via a thin adapter over its vanilla renderer's async highlight error
  callback (no source editor, worker pool or external loader).

### Review draft and citation navigation

- The view bar opens `WorkspaceShell`'s `ReviewDialog` across destinations. It
  groups the live draft by comparison, observed revision and canonical file, not
  by visible tree rows. Empty editors survive only in the open dialog and block
  copying and sending. Copy works without discovery and never clears the draft.
  Local copy and send require an inline comment and use the same displayed order.
  MR comparisons open only their own review, without agent discovery. Overall
  feedback alone can be copied or submitted; Make MR draft and Approve also work
  without feedback. Actions default to Comment only on open. Approval is tied to
  the displayed saved version and resets if Refresh replaces it. The request keeps
  each comment's original version and coordinates for [GitLab positioning and fallback](../../server/docs/protocol/changes.md#submit-a-gitlab-merge-request-review).
  Legacy MR notes in local storage remain copyable
  and removable, but cannot be edited or jumped to and block local sending.
- The local dialog observes the local result of the existing discovery queries without
  polling or exposing peers. A nonempty review defaults to the first local agent
  in native order. Its persisted core ID and terminal address survive renames,
  reordering and disappearance; a missing recipient requires explicit replacement.
- Submission belongs to the originating store, not the dialog. It locks only that
  scope's edits without rebuilding Pierre or preventing citation focus. An uncached
  checkout read guards each dispatch because the server at this origin can change.
  Failure stops dispatch; the check is not atomic with the subsequent POST.
  Before that single POST the store saves an in-flight marker, even for an MR
  action without feedback. A lost response or a marker on return means uncertain
  delivery, never automatic replay. Refusal retains the draft. Local acceptance or
  confirmed GitLab publication clears it even if a subsequent MR action fails or
  is uncertain, so retrying the action does not repost comments.
- `WorkspaceNotices` observes progress and results across scopes without resizing
  the reading area. Closing a dialog acknowledges only the store and occurrence it
  actually displayed. Uncertain delivery or action results survive dialog close.
- `WorkspaceShell` owns one local draft for Working Changes, ChunkPlan and Commits,
  plus a lazy draft per MR repository and IID, shared across reviewed versions.
  A layout effect binds each to the canonical workspace root. Early edits merge
  on first bind. Unread storage is never overwritten. Warnings for unsaved edits
  survive scope switches; a checkout change suspends all drafts until reload.
- `FileDiff` projects the active scope's comments into Unified, Split and raw View
  without knowing the recipient or submission workflow. The
  comparison, historical pin where applicable, change path, side, original path
  on renamed base lines, number and exact source quote identify a line across
  modes. Optional MR positioning (rename source on either side and old/new lines
  from diff hunks or hydrated gaps) enriches the note without affecting identity
  or citation. Raw View preserves known coordinates without fetching a diff.
  Stale notes stay in the draft without attaching to different code.
  Pierre receives coordinates only. React owns keyed light-DOM portals in the
  annotation slots, so typing does not rebuild code or reset expanded context.
  Line numbers share one keyboard tab stop; code selection remains independent.
- Opening, copying or sending a draft does not load cited files. The dialog combines cached
  analyses with the active observation exposed through `ChangesReviewApi`. Missing
  evidence (such as omitted context) is not evidence that the source changed.
- A citation navigates directly to the file, bypassing remembered paths without
  changing filters. `WorkspaceShell` waits for Refresh and analysis, checks the
  pin and path, then hands a one-shot request to `FileDiff`. It restores the
  reading mode, hydrates omitted context and asks Pierre to reveal the line.
  Raw View can substitute only for the side it serves. If the original note
  cannot be focused, the user gets a notice rather than a relocated comment.

## Comparison and recovery

- `ComparisonPicker` consumes the server-ordered current-issue catalog without
  sorting or reconstructing scope; Refresh and issue changes never rewrite the
  active comparison. Each catalog carries its captured issue and stale state so a
  new header issue cannot relabel old rows.
- MR and Commits dialogs own their drafts and cancellable link resolution via
  `ChangeSetData` (MR per the
  [MR API contract](../../server/docs/protocol/changes.md#gitlab-merge-requests);
  Commits drawing eligible repositories from `WorkspaceData` and keeping per-mode
  drafts across async identity arrival). The router writes only after
  acknowledgement, and `WorkspaceShell` retains the last resolved MR link in memory.
  Public href changes dismiss either dialog and abort pending resolution; More stays
  mounted across comparison changes for focus return.
- Comparison identity scopes analysis and short/complete patch keys, cancellation,
  observation counters and refresh coalescing. A refresh belongs to one active
  comparison occurrence (switching away retires its continuation even on return).
  Switching comparisons resets comparison-specific expansion, signal inspection and
  renderer sessions while retaining layout, filters and display preferences, and
  releases patch data.
- `ChangesNavigator` owns comparison loading, failure, stale recovery and diagnostics
  beside the tree; diagnostics add no tree nodes, stats or signals (path diagnostics
  stay selectable; entry-number diagnostics render without invented paths).
  `SelectionViewer` resolves diagnostic and missing paths before no-selection
  orientation, retaining the URL and valid siblings. File failures stay file-local;
  issue feedback stays in the header.
- Workspace Refresh and navigator Retry changes share one comparison refresh
  operation, keeping Retry disabled until the selected short patch read settles. See
  [comparison selection](../prototype/ComparisonSelection.md) for dialog UX,
  synthetic-preview labeling and pin-change notices.
