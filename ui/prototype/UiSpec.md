---
edit-only-context: AI_DOC_PLUGIN/Formats/BaseDoc/BaseDoc.format.md
---

# Forge workspace review UI

## Purpose

Help a developer scan agent-produced workspace changes, decide what deserves attention, and inspect files without losing workspace context. Repository boundaries orient one coordinated review rather than splitting it into independent tasks.

This UiSpec owns the review experience and its rationale. [Application architecture](../../docs/architecture.md) and the [server API contract](../../server/docs/protocol/overview.md), including linked detail contracts, own application boundaries and data semantics; issue specifications own delivery scope. The prototype demonstrates this design, not production acceptance or exhaustive application behavior. [README](README.md) explains the demo and its limitations; [DesignDecisions](DesignDecisions.md) records concrete presentation choices.

## Review experience

The developer scans change size and distribution, filters by type and importance, then selects a folder overview or file diff. Warnings and notices direct attention independently of importance.

A dense tree combines navigation and summaries; the main area focuses on one selection. Favor quick scanning followed by focused reading. Keep repeated labels, ordinary status badges, and implementation explanations off the working surface; expose secondary information through tooltips and expandable details.

The 100-file example exercises density, long paths, and coordinated repository changes. It implies neither a file limit nor a normal review batch size.

## Workspace and pane organization

- A compact full-width header contains the F emblem and workspace navigation. The sidebar/main divider starts below it, so pane resizing does not move navigation. The selected destination supplies workspace identity without a repeated Forge label; an unregistered workspace retains its actual identity separately. The emblem has no menu behavior.
- Provide one explicit workspace-wide Refresh beside the comparison selector. It refreshes the active comparison, selected patch, workspace identity, and local configuration. Its accessible name and hover help identify workspace-wide scope. Tree controls stay near their filters and summary.
- The sidebar starts wide enough for long paths and all change metrics. Persist its width in LocalStorage, restore it on later visits, and keep resizing usable without storage. Allow a wide sidebar while preserving usable selected-content space. Panes scroll independently; compact rows retain name readability.
- The tree root displays the workspace name (`BiCo` in the prototype), but its workspace-relative identity remains `.` for selection, copying, and navigation.
- One workspace-relative hierarchy places repository roots at their actual paths, marked by repository icons rather than separate groups, counters, or empty states. Filter and expand repositories like ordinary folders: prune branches without matching changes, retain ancestors of nested repositories, and preserve repository/codebase boundaries during directory-chain compaction. Folder summaries include matching descendants across nested repositories, counting each file once.
- Filtering may hide a selected folder without clearing selection. Direct links and browser history retain its workspace-relative identity.

## Comparison selection and review

The navigator identifies the active change set; the viewer identifies the file or folder within it. Keep those headers aligned and the source visible during review without repeating it in every patch. Put both filter rows below the navigator header. Keep workspace and current-issue context separate from comparison selection.

The comparison control opens on pointer hover and remains usable by keyboard and touch. List **ChunkPlan**, **Working Changes**, **MR**, and **Commits** in that order. Sources that need input open a dedicated dialog.

- **ChunkPlan** opens the current issue’s highest-numbered chunk plan directly. Numeric chunk directory number sorts descending across digit widths, followed by ascending exact workspace-relative path; filesystem modification time has no role. Hover, keyboard focus, or a touch tap reveals all plans in that issue; selecting an entry opens it. Explain when the issue or its plans are unavailable. Issue and chunk are labels; the exact workspace-relative path identifies the selection. The menu’s scope does not invalidate an already-open or directly linked comparison. Mark plan patches as synthetic so their hunks and counts cannot be mistaken for implementation changes.
- **Working Changes** remains the default and takes no inputs. Returning from another source takes one action.
- **MR** accepts a GitLab merge request link rather than asking for project and number separately. Resolve it to a declared repository and repository-scoped MR number, and use both to identify the active MR. The dialog focuses the link field and supports Enter to submit and Escape to dismiss. Escape, Cancel, and successful submission return focus to the selector. The selector keeps that focus as the new comparison opens. A change to the review address dismisses a pending dialog.
- **Commits** lets a developer review committed changes in one repository without touching the working tree or using a remote service. Offer only available declared repositories from the server; default to `.` when available, otherwise the first available repository. If none are available, explain why the comparison cannot be opened. Keep the repository selected when changing modes.
  - Default to **Single commit** for a new selection. Require one revision and explain that the baseline is its first parent, or the empty tree for a root commit. This also makes the baseline of a merge commit predictable.
  - In **Range**, require separate **Base** and **Head** revisions and explain that the comparison is directly from Base to Head, without a merge-base calculation. Make the mode explicit so additional modes can be introduced without changing what these inputs mean. Keep each mode’s draft values while toggling, but submit only the active mode's inputs.
  - Accept commit SHAs, refs, and Git revision expressions (e.g. `origin/master~5`). Do not imply that Forge fetches revisions or offers a commit log. Distinguish invalid inputs from a revision that cannot be resolved locally; the latter should identify the revision and explain that the developer can fetch locally and retry or change the selection.
  - Focus the repository control on open; support keyboard mode changes, Enter to submit from a revision field, and Escape to dismiss. Keep invalid drafts in the dialog and focus the first invalid field on submission. Reopen an active or failed commit comparison with its repository, mode, and requested revisions prefilled. Return focus to the comparison selector on dismissal or submission. Keep **Commits**, the repository, and the requested revision or ordered range visible while reviewing; don't substitute resolved hashes for the requested inputs.
- Choosing a source to configure does not interrupt the review. Commit only when the user opens the comparison. Cancel leaves the active comparison and file unchanged. Show invalid inputs beside the affected field and preserve the attempted inputs when reopening a comparison that failed to load.
- The URL identifies the active comparison and selected path. Explicit switches open an overview with no file selected; Back, Forward, reload, and direct links restore what the URL names. Never show data from a previous comparison under a new label. If a file no longer belongs to the comparison, keep the comparison active and explain the missing file in the viewer.
- Keep initial load failure and its recovery at the affected pane: retain the requested comparison, offer Retry and Change comparison, and do not fall back silently. A missing ChunkPlan baseline is a file-level preview failure, not an empty patch or a comparison-wide failure. Workspace Refresh re-reads the active comparison and selected patch independently of the configuration reload. Keep Retry changes disabled through the analysis and selected-patch phases of a comparison refresh. When Refresh or Retry changes accepts a different saved MR version or resolved commit pair, show a polite notice beside the comparison identity without moving the panes or taking focus. Initial load stays silent. Keep the requested path and explain an absent entry in the viewer. If a file observation differs from the accepted saved diff or commit pair, withhold its contents and direct the user to workspace Refresh. If complete context differs from the accepted short patch, retain the short patch and offer Reload file.

## Operation feedback

Show **Updating…** beside Refresh while it runs, then return to the normal control. Keep clipboard failure in a dismissible notice in the selection pane. Neither should shift the panes or steal focus. Input validation, unavailable content, and stale-state indicators belong where they affect the user's work; do not duplicate them in notifications.

## Workspace navigation

Show configured destinations in one horizontal row, with overflow under More. Do not wrap, abbreviate, or reorder names. More lists every destination in registration order, including visible entries, and identifies the current workspace even when its tile overflows. Navigation creates no browser-owned favorites.

Selection and availability remain visually independent. Availability is the hub's last observation, not agent readiness or guaranteed browser reachability. Distinguish reachable, unavailable, unknown, and stale in accessible names and complete-list status text, without tooltips on switching controls. Unavailable destinations remain actionable. Activation uses the configured URL in the same tab and does not transfer the selected review path.

### Current-issue orientation

Show the active server's selected issue directory immediately to the right of the workspace switching controls. This helps the developer identify what work belongs to the current devbox without consulting an external issue tracker.

- Display the server-provided directory as the label of the current-issue control, not as a tracker link. Use a workspace-relative directory inside the workspace and an absolute directory outside it. Do not display the issue ID separately or use tracker URLs, external issue lookups, IssueSpec parsing or additional metadata in the browser.
- Keep long directories on one line without obscuring navigation or header actions; expose the complete directory on hover when it is truncated.
- Distinguish `No current issue` from `Current issue unavailable`. A selected directory is not a guarantee that the issue still exists.
- Read context on initial load. Explicit workspace Refresh reloads local configuration (selection and hub settings), then updates issue context and the switcher inspection, independently of whether change analysis succeeds. No polling or watching is required.
- Retain usable issue context after a failed reload or read, but visibly mark it stale and explain Refresh recovery. Successful configuration reload and issue reading clear that marker; never silently imply the retained path is freshly observed.
- Context belongs only to the active server. Switching destinations must not present the previous server's issue as belonging to the new server.

### Switching the current issue

Switching issues is infrequent and changes a saved workspace setting. Open the chooser only on explicit activation (click, tap, Enter or Space), never on hover or focus alone. Opening or dismissing it makes no change.

- Show the active developer's plans directory and its immediate issue directories. Identify choices by exact workspace-relative directory and mark the current one when it belongs to the list. No selection should not prevent choosing an issue. Distinguish an empty list from an unavailable list without guessing another developer's scope.
- Activating a different directory saves it directly. On success, close the chooser and update the header and ChunkPlan catalog. Keep the open comparison, selected file and review URL unchanged, even when they refer to the previous issue.
- On save failure, keep the last accepted issue and the current review. Explain the failure in the chooser and let the user retry the attempted selection or dismiss it. Dismissing returns focus to the issue control.

### Initial production integration

On initial load, the switcher reads its own server's selected-hub inspection using the existing manual/offline read policy and ordinary query caching. Do not add a special cache lifetime to force exactly one request across remounts or eviction. Do not poll, retry automatically, refresh on focus/reconnect or review navigation, or add switcher-specific Refresh/Retry controls. Explicit workspace Refresh reloads local configuration and rereads the switcher inspection; page reload also picks up changes and recovery. Neither action waits for hub fetches/probes to succeed.

Keep all registrations, including duplicate URLs, in central order. Mark current registrations by exact normalized equality with the browser page's base URL: exclude review query/fragment and normalize the trailing slash, while preserving origin, port, and path distinctions. Do not infer equivalent hostnames or match workspace names. Highlight every match and emphasize More when a matching tile overflows. Without a match, retain actual workspace identity, including the generic fallback and identity-error recovery.

Use compact header-local content for these states, without prescribing a state-machine framework or component per state:

- Local inspection loading: quiet loading label, distinct from workspace loading.
- No selected hub: quiet “Switcher not configured” help plus actual workspace identity.
- Initially unavailable configuration: compact warning with diagnostics.
- Selected hub with no learned list or error: quiet waiting-for-hub-list label.
- Successful empty list: quiet no-configured-destinations label, not failure.
- Hub or inspection failure without a list: compact warning/details; review remains usable.
- Hub failure with a retained list: keep destinations actionable and show the source warning separately from entry availability.

Failure help explains workspace Refresh or page-reload recovery without another action button. The API owns source status and effective staleness. A hub failure does not make every entry unavailable; the browser neither recomputes remote freshness nor turns the initial snapshot into live status.

A new server may still await its first hub fetch, leaving the switcher waiting until explicit workspace Refresh or page reload. Displayed observations and stale flags may age unchanged until that next inspection; the browser does not synchronize these snapshots in the background.

The HTML example shows `bico` through `bico5`, with an optional mixed-availability scenario. Activation previews navigation while retaining the `bico` fixture. Source configuration, hub failures, and production page-load observation policy remain outside the demo.

## Visual language

Keep meanings visually distinct:

| Information | Presentation and meaning |
| --- | --- |
| File type | Recognizable neutral file-type icon. |
| Structural boundary | Yellow ordinary folders; the same shape in blue-violet for repository roots. Codebase roots have one bordered `c` after the name, with hover/focus help naming the codebase and guide directory. Repository and codebase boundaries are distinct; repository icons need no `r` marker. |
| Change kind | Name color: green added, red deleted, blue renamed/moved, neutral modified or mixed. Tree names have no metadata tooltips. |
| Importance | High bold; Medium regular; Low and None regular in a softer change color. Low/None share emphasis but remain separate filters and never become unrelated gray. |
| Selection | Row background and marker, preserving change color and importance weight. |
| Analysis signals | Separate warning/notice symbols without erasing importance or change styling. |

The UI displays analysis metadata rather than deciding source-code importance.

A folder name uses a change color only when all matching subtree changes share that kind. Its importance is the highest matching subtree importance, including its own change. These are UI projections, not Git directory operations or new server annotations.

## Filtering and totals

Server-owned filter dimensions are Type (Code, Tests, Docs, Config, Assets) and Importance (High, Medium, Low, None), mapping effective emphasis High = emphasized, Medium = normal, Low = deemphasized, None = hidden. The [API contract](../../server/docs/protocol/analysis.md) owns classification and importance semantics; [demo examples](README.md#importance-examples) only illustrate them.

Each category toggles independently. Categories within a dimension combine with OR, dimensions with AND. All types and High/Medium/Low start enabled; None starts disabled. Adjacent select-all/deselect-all actions affect both dimensions.

- Show no permanent complete-workspace counters in the header. Selecting the workspace root provides an on-demand overview under current filters.
- The sidebar count is matching/total files, retaining the complete denominator. Folder totals, including the root, cover all matching descendants regardless of expansion. Never present filtered totals as the complete workspace change.
- Changes-line totals are labeled Shown and count matching files with no collapsed ancestor, once each, excluding folder aggregates. Recalculate on expansion/filter changes. Shown hover/focus help explains that collapsed descendants are excluded and scrolling is irrelevant.

Removed lines occupy the left numeric column and added lines the right, consistently right-aligned. Blank zero values retain their column space. Binary changes and pure renames may have no line counts while remaining changes. Change counters have no tooltips.

A right-aligned folder-with-plus/minus toggle in the second filter row controls ordinary folder line counters, hidden by default. Label it Show folder counters for assistive technology and hover help. Reserve hidden counter space so signal columns stay aligned. File and repository counters always remain visible; repository totals retain subdued aggregate styling. Persist the off-by-default preference in LocalStorage and keep the toggle usable without storage in prototype and production.

This preference changes presentation only: filtering, expansion, Shown, and folder-detail totals remain unchanged. File and Shown counters have stronger visual weight than subdued folder counters, distinguishing file changes from aggregate totals. Signal tooltips, control help, and the Shown explanation remain available.

### Character-size change

Show the [source-provided Markdown character delta](../../server/docs/protocol/analysis.md#markdown-character-delta) immediately after the filename as a quiet signed number (`+12` or `−12`), not a separate column. It represents net growth or shrinkage, not edit volume. Show `—` when unavailable; omit the marker for zero or absence. Keep it visible when the name truncates and describe it separately for assistive technology without changing the selection name.

Only file rows have this marker. Folder counters and summary views remain line-based.

### Folder overview

Selecting a folder shows its workspace-relative path in the existing header and a Context section above a Type-by-Importance matrix.

The matrix's All × All cell supplies matching file/line totals without a separate summary row. When filters exclude files, show “M of N files” beside the matrix title, with hover/focus help explaining matching/complete scopes and expansion independence. Omit it when all files match, except an empty matrix retains “0 of N files”. Counts include nested repositories and ignore expansion; folder pages have no Shown total.

Context separates repository identity from Forge guidance:

- Display server-provided application order, including workspace parents and shared ancestors once. Do not infer inheritance from folder ancestry or rebuild the chain.
- Label sources Workspace parent, Workspace, Project parent, and Project folder; visually distinguish the workspace row. Include every entry without a current-status label. When base/current ownership differs, label each side separately.
- Rootless guides have no folder root. Guide-name hover/focus help shows the guide directory; help beside Forge guidance explains ordering.
- Roots are workspace-relative, displaying `.` as Workspace; outside guide directories may be absolute. Available workspace roots select folders without toggling. An unchanged registered root remains selectable without a tree row or invented changes. Missing side ownership is explicit.
- Context ignores filters and excludes codebases merely nested beneath the selection.

For the matrix:

- Show each matching intersection as file count / added lines / removed lines on one line. Matrix-title hover/focus help gives that order; show no permanent legend or repeated file-count noun.
- Use Type rows and Importance columns with equal visual weight. Labels are informational, not controls. All is the first row and data column, supplying per-importance, per-type, and complete matching-subtree totals.
- Omit categories with no matching files, but retain categories containing only binary changes or pure renames. Nonempty cells show explicit +0/−0, distinguishing matching files with no line changes from empty intersections.
- Explain a matching set with no line changes. A fully filtered-out set shows no matching changes while retaining its complete denominator.
- Keep the matrix informational: it does not change global filters. Retain the signal panel's filtered-out sources and reveal actions. Do not duplicate the tree as a descendant file list or aggregate diff excerpts.

## Warnings and notices

Signals communicate concerns independently of type, importance, and change kind. Retain originating path, severity, message, producing handler, and optional base/current line and column. Oversized-Markdown warnings show the limit and emphasize the observed size in KiB.

- Amber triangles identify warnings; quieter information circles identify notices. Tree icons have no adjacent counts.
- Strong icons mark direct signals; subdued folder/repository icons mark descendant-only signals. Evaluate severity independently: a direct notice does not strengthen an inherited warning.
- Hover/focus shows a table of severity icon, workspace-relative path, and message, without a numeric heading or visible Severity label. Both severity icons expose the item's complete list. Folder paths have trailing slashes.
- Clicking an indicator selects without toggling off an existing selection and opens structured messages below the single-line main header. Ordinary selection leaves the message summary collapsed. Details retain secondary handler/location information in a bounded scrolling area.
- Folder/repository summaries include filtered-out sources and nested repositories. Filtering prunes tree branches, not signals on surviving ancestors or selected folders. A repository with no matching descendants has no row; its signals remain discoverable through a surviving ancestor or retained selection. Identify filtered-out messages.
- Reveal file enables missing categories, expands ancestors, selects the file, and keeps messages open while preserving unrelated expansion. Message paths can also open their files.

The server owns direct signals and inclusive counts. A folder's direct signal differs from a descendant signal summarized there. Fixture aggregation demonstrates presentation, not an alternative analysis system. No separate warning filter is currently designed.

## Selection, identity, and file reading

At most one tree item is selected. Clicking a name selects it; clicking again clears selection. Folder selection shows the matching-subtree overview; file selection shows one diff.

Disclosure arrows control expansion independently. Ctrl+Click expands that folder and all matching descendant folders, even when already open, without selecting or copying; ordinary click toggles one level. On first encounter, collapse folders whose matching subtree contains only Low/None importance and expand those with Medium/High descendants, including nested repositories. Later filter changes preserve established choices; newly encountered folders receive defaults. Collapse all and Expand all sit beside Changes and affect every matching folder, including descendants of collapsed branches. Revealing a signal expands all ancestors, including newly exposed Low/None branches.

Ctrl+Click selects and copies the workspace-relative path without deselecting an already selected item. Repository roots copy their workspace-relative root, including `.`. Successful copies are silent and stable in layout; clipboard failures remain visible. Keyboard help pairs implemented gestures with actions and targets, including recursive disclosure and focused-divider resizing.

Workspace-relative paths provide identity across nested repositories, copied references, and signals. The single-line file header emphasizes the filename and contains the unified/split switch, without counters or repeated repository labels. Rename-source and binary/metadata explanations belong below it.

Each header path segment copies the workspace-relative prefix through that segment on click or Enter/Space, without navigating. Dragging selects text normally rather than copying. Use a text-selection cursor, restrained hover emphasis, and compact hover/focus help showing the copied prefix plus short Click / Drag instructions. Long paths scroll horizontally without hiding selectable segments.

Long diff lines wrap in unified and split layouts, preserving indentation and breaking unspaced tokens. Line numbers and change markers align with the first visual line.

Selection is URL-addressable and supports browser history. Filtering retains a meaningful selection even when hidden from the tree, with an explicit notice. Refresh should retain meaningful navigation/presentation state and explain a disappeared selected file.

## Observation and scope

Review does not modify compared content and proceeds through explicit Refresh. Switching the current issue changes only the saved workspace selection. Refresh status, clipboard failure, and navigation previews do not move or resize either pane. Pane failures and stale content remain visible with recovery in the affected pane. Use the Forge favicon for browser-tab recognition. Failed refresh leaves retained content visibly stale with recovery; file-level failure preserves usable navigation.

The intended renderer provides unified/split diffs and on-demand omitted context through the accepted patch API and Pierre, with explicit explanations for binary, metadata-only, and other nontext changes. The prototype illustrates only part of this behavior. Initial-load, retry, context-expansion failure, and refresh reconciliation remain application requirements whose full interaction design is not established by demo scenario switches.

Comments, reviewed flags, checkpoints, agent controls, Git mutations, and path search remain outside this design. Category filters and tree navigation provide selection. File/directory transitions retain one canonical entry: count its own change and descendants once while preserving both-side ownership and selectable identity. Fixtures do not exhaust production topology, failure states, or browser behavior; installed-browser acceptance verifies the delivered application.
