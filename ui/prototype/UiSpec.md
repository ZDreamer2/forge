---
edit-only-context: AI_DOC_PLUGIN/Formats/BaseDoc/BaseDoc.format.md
---

# Forge workspace review UI

## Purpose

Help a developer understand agent-produced changes across a workspace, decide what deserves attention, and inspect individual files without losing the overall change context. Repository boundaries orient the review; coordinated changes remain one workspace-level task.

This UiSpec owns the review experience and its rationale. The [application architecture](../../docs/architecture.md) and [server API contract](../../server/docs/protocol/overview.md), including its linked detail contracts, own application boundaries and data semantics; issue specifications own delivery scope. The prototype demonstrates the design, not production acceptance.

[README](README.md) explains how to explore the demo and its limitations. [DesignDecisions](DesignDecisions.md) records concrete presentation choices. The prototype is a working example of this design, not an exhaustive specification of application behavior.

## Review experience

The developer first scans the size and distribution of workspace changes, narrows the visible files by type and importance, then selects a file to read its diff. Folder selection provides an intermediate overview. Warnings and notices direct attention to concerns that may need examination regardless of the file's importance.

The interface favors quick scanning followed by focused reading. A dense, readable tree carries navigation and summary information; the main area gives space to one selected file. Repeated labels, ordinary status badges, and implementation explanations stay out of the main working surface. Secondary information remains available through tooltips and expandable details.

The 100-file example exercises density, long paths, and coordinated repository changes. It is a layout exercise rather than a file-count limit or a suggested normal review batch size.

## Workspace and pane organization

- One compact, full-width header identifies the workspace and reserves space for primary navigation. Workspace identity replaces a repeated Forge text label; the F emblem remains beside it. The sidebar/main divider stops below this header so navigation is independent of review-pane resizing.
- Explicit Refresh belongs beside the Changes heading, separate from collapse/expand controls. Its accessible name and hover help identify the workspace-wide scope; it does not merely refresh the tree. Tree controls stay near their associated filters and Changes summary.
- Workspace destinations occupy the header beside the F emblem. Show literal configured names in stable registration order, with availability separate from current selection. The selected destination replaces a duplicate workspace title; the tree retains actual workspace identity. If the current workspace is not registered, retain its identity separately rather than inventing a registration. The F emblem has no menu behavior.
- The sidebar starts wide enough to scan long paths alongside all change metrics. Its width is persisted in LocalStorage and restored on subsequent visits, with resizing still usable when storage is unavailable. Allow widths beyond the former narrow limit while retaining usable space for the selected content. The sidebar and main content scroll independently. Compact rows expose more context without reducing name readability. The fixed-light appearance and restrained controls support sustained reading.
- The tree root displays the workspace name (`Bico 2` in the prototype), while its workspace-relative path remains `.` for selection identity, copying and navigation.
- One workspace-relative file/folder hierarchy includes repository roots at their actual paths, distinguished by a repository icon rather than separate groups, counters or empty states. Repository roots follow the same filtering and expansion behavior as ordinary folders: only branches leading to matching changes appear. Ancestors needed to reach nested repositories remain visible; directory-chain compaction preserves repository and codebase boundaries. Folder summaries include matching descendants across nested repositories, counting each changed file once. Filtering may hide a selected folder without clearing its selection; direct links and browser history retain its workspace-relative identity.

## Workspace navigation

Provide direct access to configured workspace destinations in one horizontal row, with trailing destinations accessible through More when space is limited. Do not wrap or abbreviate names to force every destination into the row. More exposes the complete ordered list, including visible destinations, and identifies the current workspace even when its direct entry overflows. Navigation does not reorder destinations or create browser-owned favorites.

Current selection must remain distinguishable independently of availability. Availability describes the hub's last observation, not agent readiness or guaranteed browser reachability. Distinguish reachable, unavailable, unknown and stale observations; expose status text in the complete list and accessible destination names, without tooltips on switching controls. Unavailable destinations remain actionable. Real navigation uses the configured URL in the same tab, without transferring a selected review path to another workspace.

### Initial production integration

The switcher reads its own server's selected-hub inspection on initial load, using the existing manual/offline read policy and ordinary query caching. No special cache-lifetime mechanism is required to enforce exactly one request across arbitrary remounts or cache eviction. Easy switching is the immediate goal; live availability synchronization is deferred. Do not poll, retry automatically, update on focus/reconnect or review navigation, or add switcher Refresh/Retry controls. Page reload picks up registrations, configuration changes and recovery. Workspace Refresh remains a separate workspace-wide review operation, not a hub refresh.

Keep all registrations, including duplicate URLs, in central order. Current styling uses exact normalized equality with the browser page's base URL, excluding review query/fragment and normalizing the trailing slash while preserving origin/port/path distinctions. Do not infer equivalent hostnames or match workspace names. Highlight all matching registrations; More is emphasized if any matching tile overflows. If none match, retain the actual workspace identity separately, including the existing generic fallback and identity-error recovery when identity cannot load.

Use compact header-local presentation for these distinct states. These are message/content distinctions, not a requirement for a state-machine framework or a separate component per state:

- Local inspection loading: a quiet loading label, separate from workspace loading.
- No selected hub: a quiet “Switcher not configured” help indicator and actual workspace identity.
- Initially unavailable configuration: a compact warning with diagnostic details.
- Selected hub, no learned list and no error: a quiet waiting-for-hub-list label.
- Successful empty list: a quiet no-configured-destinations label, not a failure.
- Hub or local inspection failure without a list: a compact warning/details, leaving review usable.
- Hub failure with a retained list: keep all destinations actionable and show the source warning separately from each entry's recorded availability.

Failure help explains page reload recovery without adding a switcher action button. The API owns source status and effective staleness. Show availability as a recorded hub observation, never as agent readiness or guaranteed browser reachability. Preserve reachable, unavailable, unknown and supplied stale distinctions in accessible names and complete-list status text; a hub-level failure does not make every entry unavailable. No browser clock recomputes remote freshness or turns the initial snapshot into live status.

Accepted first-delivery limitations: a freshly started server may still be waiting for its first hub fetch at the time of inspection, leaving the switcher waiting until page reload. A displayed observation or stale flag can also age unchanged until reload. These are intentional scope limits, not reasons to add background synchronization.

The HTML example shows Bico 1–5, Eden and Admin with illustrative availability. Destination activation previews navigation while retaining the Bico 2 review fixture; it does not load another workspace. Source configuration, hub failures and the production page-load observation policy remain outside this demonstration.

## Visual language

Separate meanings remain distinguishable so that one visual treatment does not erase another.

| Information | Presentation and meaning |
| --- | --- |
| File type | Recognizable neutral file-type icon. |
| Structural boundary | Yellow folder icons for ordinary directories; the same shape in blue-violet for actual repository roots. Repository and codebase boundaries are distinct concepts. Codebase roots have one bordered `c` marker immediately after the name, with hover/focus help naming the codebase and its guide directory; repository icons need no additional `r` marker. |
| Change kind | Name text: green added, red deleted, blue renamed/moved, neutral modified or mixed. Tree names have no metadata tooltips. |
| Importance | High bold, Medium regular, Low and None regular in a softer version of the change color. Low importance does not turn an added/deleted/moved name into unrelated gray text. |
| Selection | Row background and marker, preserving the name's change color and importance weight. |
| Analysis signals | Separate warning/notice symbols; importance and change styling remain intact. |

Low and None share visual emphasis while remaining separate filter categories. The UI displays analysis metadata rather than deciding which source code is important.

A folder name uses a change color only when all matching changes in its subtree share that kind. Its importance is the highest matching subtree importance, including its own change when present. These are UI projections, not Git directory operations or new server annotations.

## Filtering and totals

The filter dimensions are server-owned Type (Code, Tests, Docs, Config, Assets) and Importance (High, Medium, Low, None). Importance maps effective emphasis: High = emphasized, Medium = normal, Low = deemphasized, None = hidden. The UI displays analysis results rather than evaluating classification or importance policy. The [API contract](../../server/docs/protocol/analysis.md) owns those semantics; the [demo examples](README.md#importance-examples) illustrate global suffix rules and project-scoped policies without implementing them.

Each category name is a toggle. Categories within a dimension combine with OR; the dimensions combine with AND. All types and High/Medium/Low start enabled; None starts disabled. Adjacent select-all and deselect-all actions affect both dimensions. This gives the developer control over attention while keeping lower-priority work accessible.

Do not show permanent complete-workspace counters in the header: the default surface should focus attention on matching changes, not the volume of all changes. Select the workspace root for an on-demand overview using the folder matrix and current filters. The sidebar's matching/total file count retains the complete denominator. Folder line totals, including the workspace root, cover all matching descendant files regardless of expansion. The Changes-line totals are labeled Shown and cover only matching files with no collapsed ancestor, counting each file once and never including folder aggregates. They recalculate when expansion or filters change. The Shown label has a hover/focus tooltip explaining that collapsed descendants are excluded and scrolling does not affect the total. Filtered totals are never presented as the full size of the workspace change.

Removed lines occupy the left numeric column, added lines the right. Consistent right alignment supports scanning additions and deletions independently. Zero values are blank while their column space remains; binary changes and pure renames can have no displayed line counts without ceasing to be changes.

Change counters have no tooltips. A compact folder-with-plus/minus icon toggle, labeled Show folder counters for assistive technology and hover help, sits right-aligned in the second row of filter actions and controls ordinary folder line counters, hidden by default. Hidden counters retain their layout space so warning and notice indicators stay in the same columns. File and repository counters always remain visible; repository totals retain the subdued aggregate styling. Persist this preference in LocalStorage, with an off default and a usable toggle if storage is unavailable, in both the prototype and production. This is presentation only: filtering, expansion, Shown totals and folder-detail totals do not change. File and Shown counters have stronger visual weight than regular, subdued folder counters, distinguishing actual file changes from aggregate subtree totals. Signal tooltips, control help, and the Shown explanation remain available.

### Character-size change

For Markdown (`.md`, case-insensitive) files only, show signed net character-count change immediately after the filename as a quiet file marker, not a separate counter column. This is current count minus baseline count: growth or shrinkage, not current document size, edit volume or byte size. Keep the marker minimal: a signed number without parentheses or a visible unit suffix. Its accessible description identifies it as net character change. Do not show character markers or totals on folders, repository roots, Shown, non-Markdown files or the folder overview matrix. The folder-counter preference affects line totals only.

Omit the marker when the known character delta is zero, including pure renames. Distinguish unavailable counts with a dash rather than treating them as zero, and provide an accessible description of the marker's meaning. The comparison source supplies character facts and availability; the UI must not estimate them from bytes, line counts or visible excerpts.

### Folder overview

Selecting a folder shows its workspace-relative path in the existing header. The matrix's All × All cell supplies matching file and line totals; do not duplicate them in a separate summary row. When filters exclude files, show “M of N files” inline beside the matrix title, with hover/focus help explaining matching/complete scopes and expansion independence. Omit this count when all files match, except that an empty matrix retains “0 of N files” beside its title. Counts include nested repositories and are independent of expansion; the folder page has no Shown total.

Above the matrix, Context separates repository identity from a Forge guidance table:

- Display the server-provided application order, including workspace parents and shared ancestors once. Folder ancestry alone does not imply inheritance; the UI does not rebuild the chain.
- Source labels distinguish Workspace parent, Workspace, Project parent and Project folder; the workspace row is visually distinct. All entries participate, without a current-status label. When base/current ownership differs, label each side's context separately.
- Rootless guides have no folder root. Guide-name hover/focus help shows the guide directory; help beside Forge guidance explains ordering. Keep these explanations out of permanent prose.
- Roots are workspace-relative, with `.` displayed as Workspace. Guide directories outside the workspace may be absolute. Available workspace roots select folders without toggling; an unchanged registered root remains selectable without a tree row or invented changes. Missing side ownership is explicit rather than inferred.
- Context remains independent of filters and excludes descendant codebases merely nested beneath the selection.

A Type-by-Importance matrix shows each matching intersection as file count / added lines / removed lines on one line, with no repeated file-count noun. Hovering or focusing the matrix title explains the order as “Files / added lines / removed lines”; no permanent legend is shown. Nonempty cells show explicit +0/−0 when there are no line changes, distinguishing them from empty intersections. Types are rows and importance levels are columns, with equal visual weight for both axes; their filter-like labels are informational, not controls. All is the first row and first data column: the column gives each type's total, the row gives each importance total, and their intersection is the complete matching-subtree total. Categories with no matching files are omitted, but categories containing only binary changes or pure renames remain with their file counts. Empty intersections are distinguishable from matching files with no line changes. A matching set with no line changes has an explicit explanation; a fully filtered-out set shows a no-matching-changes state while retaining its complete denominator. The matrix is informational and does not change global filters. The existing signal panel retains filtered-out sources and reveal actions. The folder page does not duplicate the tree as a descendant file list or aggregate diff excerpts.

## Warnings and notices

Signals communicate concerns independently of type, importance, or change kind. An unimportant file can still need attention. Signals retain their originating path, severity, message, producing handler, and optional base/current line and column.

- Oversized-Markdown warnings include the observed file size in bytes, not just the limit. Size reporting does not alter the warning condition.
- Amber triangles identify warnings; quieter information circles identify notices. Tree icons have no adjacent numbers.
- A strong icon indicates a signal attached directly to that item. A subdued folder/repository icon indicates descendant-only signals. Each severity is evaluated independently, so a direct notice does not strengthen an inherited warning. This distinction helps locate the actual sources.
- Hover or focus shows a table of severity icon, workspace-relative path, and message. There is no numeric heading or visible Severity label. Both severity icons expose the item's complete signal list. Folder paths have trailing slashes.
- Clicking an indicator selects the item without toggling an existing selection off and opens the same structured messages below the single-line main header. Ordinary selection leaves a collapsed message summary. Details retain secondary handler/location information and a bounded scrolling area.
- Folder and repository signal summaries include filtered-out sources, including sources in nested repositories. Filtering controls which tree branches appear, not the contents of signal summaries on surviving ancestors or selected folders. A repository with no matching descendants has no tree row; its signals remain discoverable through a surviving ancestor or retained selection.
- Filtered-out messages identify that state. Reveal file enables the relevant missing categories, expands the file's ancestors, selects it, and keeps messages open while preserving unrelated expansion state. Message file paths can also open the associated file.

The server owns direct signals and inclusive counts. A signal attached to a folder is distinct from a descendant signal summarized there. The prototype's fixture aggregation demonstrates the presentation, not an alternative analysis system. No separate warning filter is currently designed.

## Selection, identity, and file reading

There is at most one selected tree item across files and folders. Clicking its name selects it; clicking again clears selection. Disclosure arrows independently control expansion. Ctrl+Click on a disclosure expands that folder and all its matching descendant folders, even when already open; it does not select or copy an item. Ordinary click keeps its one-level toggle behavior. On first encounter, folders whose matching subtree has only Low/None importance start collapsed; a Medium/High matching descendant keeps the folder expanded by default. These defaults use the highest matching subtree importance, including nested repositories. Subsequent filter changes preserve established expansion choices; newly encountered folders receive the default. Collapse all and Expand all apply to every matching folder, including descendants of collapsed branches, and sit beside the Changes label. Revealing a signal source expands all its ancestors, including newly exposed Low/None branches. Folder selection shows the matching-subtree overview; file selection shows one diff.

Ctrl+Click selects and copies the workspace-relative path, keeping an already selected item selected. Repository roots copy their workspace-relative root, including `.` for the workspace root. Successful copies are silent and do not shift the layout; clipboard failures remain visible. Keyboard help presents implemented shortcuts as a readable list, with each gesture paired with its action and target, including recursive disclosure expansion and focused-divider resizing.

Workspace-relative paths give consistent identity across nested repositories, copied references, and signal messages. The single-line file header shows that path with stronger filename emphasis and the unified/split switch, without counters or repeated repository labels. Each header path segment copies the workspace-relative path through that segment on click or Enter/Space, without navigating. Mouse dragging selects text normally and does not copy to the clipboard. Use a text-selection cursor and restrained hover emphasis. Compact hover/focus help shows the copied prefix followed by short Click / Drag instructions; copy semantics remain unchanged. Long paths scroll horizontally rather than hiding selectable segments. Rename-source and binary/metadata explanations belong below the header. Long diff lines wrap in both unified and split layouts, preserving indentation and breaking long unspaced tokens rather than clipping content. Line numbers and change markers stay aligned with the first visual line.

Selection is URL-addressable and supports browser history. Filtering retains a meaningful selection even if it becomes invisible in the tree, with an explicit notice. Refresh should retain meaningful navigation and presentation state and explain when a selected file disappears.

## Observation and scope

Review is read-only and proceeds through explicit Refresh. Service/status messages, including refresh failure, clipboard failure and navigation previews, remain outside the working layout flow: their appearance must not move or resize the tree or selected content. Actionable failures remain available until recovery rather than vanishing before they can be acted on. The page has a recognizable Forge favicon for locating its browser tab. A failed refresh leaves retained content visibly stale and offers recovery. A file-level failure should preserve usable navigation. Initial-load, retry, context-expansion failure, and refresh reconciliation are application requirements whose full interaction design is not established by the demo's scenario switches.

The intended renderer provides unified/split diffs and on-demand omitted context using the accepted patch API and Pierre. Binary, metadata-only, and other nontext changes need explicit explanations. The prototype only illustrates part of that behavior. Comments, reviewed flags, checkpoints, agent controls, and Git mutations remain outside this viewer design.

Path search remains outside this design. Category filters and tree navigation provide selection. File/directory transitions retain one canonical entry: count its own change and descendants once, preserving both-side ownership and selectable identity. Prototype fixtures do not exhaust production topology, failure states or browser behavior; installed-browser acceptance verifies the delivered application.
