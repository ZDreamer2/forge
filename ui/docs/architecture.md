---
edit-only-context: AI_DOC_PLUGIN/Formats/BaseDoc/BaseDoc.format.md
---

# Forge UI architecture

The standalone React application owns browser presentation and frontend data
access. [Application architecture](../../docs/architecture.md) owns the server/UI
authority boundary; [build guidance](forge/on-build.md) owns tooling and acceptance.

## UI ownership

`App.tsx` owns providers and router integration; `Routes/` validates addresses and
passes selection/navigation through the review component's public interface. The
URL identifies either an Issue document or a review comparison and optional selected path. `/?view=issue` opens the roadmap and `/?view=issue&document=spec` opens the specification. Mixing Issue and review parameters invalidates the address. Plain `/` selects Working Changes. Exact-path ChunkPlan URLs restore synthetic previews. MR URLs name the declared repository and IID. Commits URLs name the declared repository, mode and exact requested revisions. Both use literal Git paths for selected files. Invalid, duplicate or mixed comparison inputs stay invalid and issue no fallback working-change request. History and direct links always use the addressed selection.

WorkspaceReview remembers the last location, Issue document and up to 50 recent
comparison selections per canonical `workspace.root` in this origin's local storage.
Switching views restores the remembered document or file. Each new comparison
starts at its overview, and visiting an overview clears that comparison's selection.
Explicit document links take precedence. Failed writes retain changes for this mount.
If Refresh reports another checkout, persistence stops until the page reloads.

WorkspaceSidebar and QuickOpen link to `/?resume=1` on the destination server.
This parameter must appear alone. The destination waits for workspace identity
before accessing saved locations or loading a comparison, then replaces the handoff
in history with the canonical saved address (default `/`). If identity fails, the
user can retry or choose Working Changes. An ordinary click on the current workspace
keeps a valid view in place. After a checkout change, the link reloads the destination
to establish a new identity.

`ui/src/Components/WorkspaceReview/` owns the review experience:

| Owner | Responsibility |
| --- | --- |
| WorkspaceReview | Composes panes; owns filters, cross-pane selection/copy actions, layout and display preferences with best-effort browser persistence and coordinated explicit Refresh |
| Owned WorkspaceData | Workspace identity and repository-context reads, independent failure/retry and freshness |
| Owned CurrentIssueData | Accepted current-issue reads, explicit chooser reads and acknowledged selection writes |
| IssueView | Read-only document selection, path display, agreement with the issue header and recovery for missing or unreadable files |
| Owned IssueDocumentsData | Lazy reads of both accepted issue documents and cache reconciliation on configuration reload and issue selection |
| MarkdownPreview | Shared Markdown rendering and Shiki highlighting for IssueView and FileDiff, with workspace links routed by the caller |
| Owned ChunkPlansData | Current-issue catalog reads, captured issue identity, cancellation and reconciliation after reload or selection acknowledgement |
| ComparisonPicker | Horizontal destination row and active comparison identity above the review panes, plan catalog and MR/Commits dialogs |
| Owned LocalConfigurationData | Full local-configuration reload, per-concern reconciliation, and mutual exclusion with current-issue writes independent of comparison work |
| CurrentIssue | Active server's selected directory, absent/unavailable/stale context and explicit issue-chooser interaction |
| Owned ChangeSetData | MR and commit link resolution, comparison analysis, short/complete patch reads, full-file content reads, and coordinated Refresh |
| Owned WorkspaceSummariesData | Active and peer summaries, polling and forwarding external issue changes to CurrentIssueData |
| WorkspaceSidebar | Active workspace, registered destinations in hub order, issue and outgoing commit details; owned ServerHubData reads the selected-hub inspection |
| QuickOpen | Filters available views and registered workspace names using the same hub inspection and destination helpers exposed through WorkspaceSidebarApi |
| ChangesNavigator | Controlled filters at the top of the tree, hierarchy presentation, private tree projection and expansion/reveal lifecycle |
| SelectionViewer | Canonical selected-entry metadata, folder Context and Type-by-Importance matrix, path-prefix controls, signal details/disclosure and no-selection orientation, independently of navigator rows |
| ChangesSummary | Shared informational file and line counters used by navigator and viewer |
| SignalSummary | Shared warning/notice indicators and complete informational tooltip lists |

WorkspaceReview coordinates Quick Open and the comparison dialogs. It mounts ComparisonPicker between the workspace header and `main`, so ChangesNavigator starts with filters alongside SelectionViewer. WorkspaceReview docks the collapsible WorkspaceSidebar on the left. The change tree sizes against the remaining review area. The two preferred widths are independent; space constraints clamp them without overwriting them. On narrow screens the sidebar overlays the review without changing the desktop collapse preference. It stays mounted when hidden so collapse never interrupts hub inspection or Refresh.

## Data and derived state

The DataLibs share one QueryClient and default to manual reads independent of public-network connectivity. They own endpoint
and query definitions. The review coordinates WorkspaceData and ChangeSetData
refresh operations rather than maintaining another cache or refresh controller.
ServerHubData belongs to WorkspaceSidebar and reads its same-origin hub
snapshot through ordinary query caching. Explicit workspace Refresh reloads local
configuration, then starts current-issue context, selected-hub inspection and catalog reads independently.
Review navigation, focus and reconnect do not refresh these snapshots. The reload
and its follow-up reads run independently of change analysis; neither failure can
prevent the other's attempt. Retained issue context is visibly stale after a failed
reload or inspection. Initial absence and unavailability remain distinct.
LocalConfigurationData owns the reload mutation and its reconciliation after
either an acknowledgement or a transport failure, including after unmount.
It retires pre-reload catalog reads without waiting for issue or hub reads.
Transport failure retains useful data as stale. A successful reload or issue
write can establish issue/catalog configuration freshness. Hub freshness follows
its own reload concern. A listing retry recovers catalog reads only.
Completion retains the typed per-concern reload response after dependent reads
settle. Follow-up failures stay with their reads. The
[workspace navigation specification](../prototype/WorkspaceNavigation.md#initial-production-integration) owns
its status presentation and accepted snapshot limitations. Data access stays local to
this feature; external consumers enter through the feature's public interfaces.

WorkspaceSummariesData polls every 30 seconds in visible tabs, even with the sidebar collapsed.
Refresh requests a fresh local Git observation; an acknowledged issue selection patches the active
summary and starts an ordinary read. Neither waits for peer summaries. A changed active issue
can update the settled header, catalog and documents without reloading configuration or changing
an open comparison. Local mutations take precedence over overlapping observations. Summary
failures are independent of hub reachability and never remove destinations.

Only IssueView subscribes to document reads. Reload and issue selection refresh active
documents and invalidate inactive snapshots. An interrupted refresh resumes on
the next visit. Refresh in Issue leaves cached comparisons untouched. When the
header and documents identify different issues, IssueView withholds the text until
the reads agree. A document retry alone cannot confirm configuration freshness.
IssueView routes workspace links to exact sibling document paths and valid
ChunkPlan comparisons. Embedded images appear as text to avoid implicit requests.

The issue header opens the chooser explicitly. CurrentIssueData reads a fresh
choice list for each opening and applies an acknowledged selection even after the
initiating view unmounts. It retires superseded issue work and uses ChunkPlansData to retire
mismatched rows and reread the catalog. Save failure preserves the accepted header
and offers retry; an uncertain outcome also offers workspace Refresh. Catalog
failure after an acknowledgement stays in the catalog. LocalConfigurationData
admits at most one reload or issue write per query client, including across view
remounts. Admission lasts through each mutation's required reconciliation;
the save's catalog reread can finish separately. WorkspaceReview composes the
reload with independent comparison and workspace reads. The issue write is
independent of the exact-path comparison, file selection and review URL.

Shared pure review analysis derives canonical selection subjects and count scopes
from server facts. It contains no rendered hierarchy or expansion. The navigator
alone projects the ordinary workspace-relative hierarchy, pruning every branch
without matching changes, including repository roots. Canonical subjects retain
empty, unavailable and filtered repositories for direct selection. Workspace-contained
guide roots also remain selectable from Context when absent from analysis nodes;
these identity-only subjects add no navigator rows, counts or side ownership.
Before analysis is available, repository placeholders keep unknown changes distinct
from an analyzed empty tree. Filtering, omission or collapsing cannot remove the viewer's
access to a selected subject.
Tree counts and selection summaries share the own-entry counting implementation,
not competing derivations. Derived analysis/projections are reused across unrelated
layout and clipboard updates.

## Selected-entry presentation

SelectionViewer composes the canonical subject, secondary analysis metadata, signals
and an owned FileDiff. Structural folders and repository placeholders issue no file
reads; an own changed entry still has a diff when it also has children. Signal sources come from direct server annotations and canonical child links,
including nested repositories and filtered entries. Inclusive server counts own
indicator presence; direct annotations determine strength independently per severity.
A shared traversal index retains each attributed message once and derives subject
lists on demand. Identity-only placeholders never create signal membership.

WorkspaceReview coordinates inspection, source navigation and explicit reveal through
the panes' public props. Inspection selects without toggling and opens viewer details.
Source navigation preserves filters; reveal additionally unions the source's missing
categories and asks the navigator to expand its ancestors. Same-path actions create
a new request occurrence without adding history. These transient commands are not
another selection record. Each pane consumes an occurrence once when its selected
target resolves; newer commands and unrelated navigation invalidate pending work.

Disclosure belongs to SelectionViewer. Ordinary selection and history start collapsed;
explicit inspection reopens it, including a repeated action on the same subject.
Filters and Refresh preserve the user's choice while that subject and its signals
survive. Losing the last signal removes obsolete details and resets disclosure.
Messages always come from the accepted analysis observation: pending reads retain
them, and failed reads mark retained analysis stale through the existing data owner.
Navigator address resolution and explicit reveal have separate lifetimes, so a
topology-only Refresh does not reopen manually collapsed ancestors.

SelectionViewer's FolderContext presents server-resolved guidance in supplied order,
using workspace or present-side owner composition from the
[API contract](../../server/docs/protocol/analysis.md). Repository
context stays separate; differing side ownership remains explicit. Identity-only
guide roots can show their registered composition without inferring side ownership.

The owned PathHeader handles prefix activation and native text selection;
WorkspaceReview performs clipboard writes and reports failures; successful copies
are silent and add no layout content.
Folder-root navigation selects without toggling or invoking signal inspection.
The [change review specification](../prototype/ChangeReview.md) owns presentation and interaction
requirements for Context, the matrix and path controls.

## Selected-file observations

ChangeSetData owns complete comparison/path/context query identity and the shared manual/offline read
policy. Selection acquires a fresh short observation; leaving cancels its reads
and releases inactive patch data. Clicking an inline hunk-separator expand control alone acquires complete
context, hydrating the active renderer session so the requested hunk expands immediately without a separate pre-load button. Every new short request and coordinated Refresh retires complete context,
including when the short reload fails and leaves visibly stale usable content.
Expansion resumes only after the short read recovers successfully.
Refresh settles the analysis attempt before reloading the current short reader. The accepted analysis determines whether the path still represents a changed file, including after a file switch during Refresh. A failed analysis allows the patch retry against retained analysis. Workspace-context retry remains independent. Filters, signals and view mode do not change file request identity.

FileDiff owns the unified/split/view mode and Markdown rendered/raw preferences for the mounted review, observation-local
parser models, context compatibility, expansion, full-file reading (Pierre `File` for code/raw Markdown and safe read-only `MarkdownPreview` using `react-markdown` + `remark-gfm` + `remark-frontmatter` with shared Shiki highlighting), and local recovery. Its private
presentation session accepts complete observations once and keeps short, hydrated,
incompatible, refused and failed context mutually exclusive. The view consumes the
session's model and recovery action; it does not maintain parallel lifecycle flags.
Incompatibility survives complete-context retirement and failed reloads until a
successful short-observation replacement mounts a new session. Its cooperating
header control shares only that presentation scope. Query caches renderer-neutral
API responses; mutable Pierre models stay inside FileDiff. File-response sides,
modes, ownership and baseline describe the displayed patch; analysis continues to
own the canonical tree, signals and totals. A disagreement labels the older summary
and points to **Refresh** in the workspace header. That operation independently refreshes workspace identity and comparison analysis/patch while LocalConfigurationData owns configuration and catalog reconciliation.

Complete context is a separate observation of live or historical content. Before hydrating short Git hunks, the presentation checks the historical pin when present. The adapter verifies canonical side and baseline identity, changed-block coordinates, payload and EOF, and every represented short context line against reconstructed full sides. Hunk merging alone is compatible. A complete-context mismatch preserves the accepted short view and offers **Reload file**.
The accepted analysis pin governs every successful short historical result, including
a no-change result. If the file response carries a different or missing pin, the
viewer withholds its content and directs the user to workspace **Refresh**.
A failed attempt can retain a matching stale patch. HTTP failures and refusals
keep a compatible short diff usable. Strict parser, renderer and
asynchronous highlighting failures stay within the file capability and report once
through the existing console destination. A failed renderer offers the literal plain
patch as a reading fallback. Metadata, signals and tree remain usable.

Pierre renders read-only Shadow DOM using its supported styling surface, bundled
Shiki JS resources and the fixed light theme. The released vanilla renderer exposes
the async highlight error callback needed for local containment; a small adapter
connects it to React's file view. No editor, worker pool or external resource loader
participates.

## Comparison and recovery

The picker consumes the server-ordered current-issue catalog without sorting or reconstructing scope. Highest numeric chunk number, then ascending exact path, determines the server default. Refresh and changed issue selection never rewrite the active comparison. The catalog carries its own captured issue and stale state; a new header issue cannot relabel old rows.

The picker’s MR dialog owns the pasted draft and its cancellable submission. ChangeSetData resolves it through the [server’s MR contract](../../server/docs/protocol/changes.md#gitlab-merge-requests) and returns the canonical repository and IID. The router writes that selection only after acknowledgement. WorkspaceReview retains the last resolved link in memory for reopening the matching comparison. The Commits dialog takes eligible repositories from the existing workspace identity read. Its repository preference and per-mode drafts last while the dialog is open, including when identity arrives after editing begins. Single commit mode also accepts a pasted GitLab commit link, resolving the declared repository and commit SHA through ChangeSetData without requiring manual repository selection. It reopens from the exact requested selection in the URL. A change to the router’s public href dismisses either dialog and aborts pending link resolution. More stays mounted across comparison changes and receives focus on dialog dismissal or acceptance.

Comparison identity scopes analysis and short/complete patch keys, cancellation, observation counters and refresh coalescing. A refresh belongs to one active occurrence of a comparison. Switching away retires its continuation, including when navigation subsequently returns to the same selection. Source switches reset comparison-specific expansion, signal inspection and renderer sessions while retaining layout, filters and display preferences. Patch data is released after leaving.

The navigator owns comparison loading, failure, stale recovery and diagnostics beside the ordinary tree. Diagnostics add no tree nodes, statistics or signals. Path diagnostics are selectable; entry-number diagnostics stay visible without invented paths. The viewer resolves diagnostic and missing paths before no-selection orientation, retaining the URL and valid siblings. ChunkPlan overview and patches identify Synthetic preview. File failures and context recovery stay file-local. Issue feedback stays in the header beside the active workspace name. Workspace Refresh precedes that name and reports progress at the right without shifting either pane. Clipboard failure gets a dismissible notice in the selection pane; there are no timed notifications.

During review, Workspace Refresh and navigator Retry changes share the comparison refresh operation. Retry
is disabled until that operation settles, including the selected short patch read.
The URL retains the requested comparison and path as resolved analysis pins advance.
A polite notice beside the comparison identity announces an accepted change in
saved MR version ID or in either revision of a resolved local commit pair.
The first accepted pin stays silent. The viewer explains a missing path while the navigator
keeps the remaining changes available.
