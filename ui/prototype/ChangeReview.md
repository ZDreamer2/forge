# Change review

This contract applies the shared [UiSpec](UiSpec.md) invariants to the change tree, folder overviews, signals, selection, and file presentation.

## Workspace and pane organization

- Keep [workspace navigation](WorkspaceNavigation.md) independent of the change tree. Resizing the tree does not move global navigation or hide the current workspace and issue.
- Keep one explicit Refresh with the active workspace identity, available across views even when workspace navigation is collapsed. Keep its accessible name `Refresh workspace` without a tooltip. Tree controls stay near their filters and summary. [Comparison selection](ComparisonSelection.md#refresh-and-comparison-recovery) owns coordinated Refresh behavior.
- Start the sidebar wide enough for long paths and all change metrics. Persist and restore its width in LocalStorage when available. Allow a wide sidebar while preserving usable selected-content space.
- The tree root displays the workspace name (`bico` by default in the prototype) but retains `.` as its workspace-relative identity for selection, copying, and navigation.
- One workspace-relative hierarchy places repository roots at their actual paths, marked by repository icons rather than separate groups, counters, or empty states. Filter and expand repositories like ordinary folders: prune branches without matches, retain ancestors of nested repositories, and preserve repository/codebase boundaries during directory-chain compaction. Folder summaries include matching descendants across nested repositories, counting each file once.
- Filtering may hide a selected folder without clearing selection. Direct links and browser history retain its workspace-relative identity.

Keep clipboard failure in a dismissible selection-pane notice. Refresh status, clipboard failure, and navigation previews neither shift panes nor steal focus. Put validation, unavailable content, and stale-state indicators where they affect work, not in duplicate notifications.

## Visual language

| Information | Presentation and meaning |
| --- | --- |
| File type | Recognizable neutral file-type icon. |
| Structural boundary | Yellow ordinary folders; the same shape in blue-violet for repository roots. Codebase roots have one bordered `c` after the name, with hover/focus help naming the codebase and guide directory. Repository and codebase boundaries are distinct; repository icons need no `r` marker. |
| Change kind | Name color: green added, red deleted, blue renamed/moved, neutral modified or mixed. Tree names have no metadata tooltips. |
| Importance | High bold; Medium regular; Low and None regular in a softer change color. Low/None share emphasis but remain separate filters and never become unrelated gray. |
| Selection | Row background and marker, preserving change color and importance weight. |
| Analysis signals | Separate warning/notice symbols without erasing importance or change styling. |

The UI displays analysis metadata rather than deciding source-code importance. A folder name uses a change color only when all matching subtree changes share that kind; its importance is the highest matching subtree importance, including its own change. These are UI projections, not Git directory operations or new server annotations.

## Filtering and totals

Server-owned filter dimensions are Type (Code, Tests, Docs, Config, Assets) and Importance (High, Medium, Low, None), mapping effective emphasis High = emphasized, Medium = normal, Low = deemphasized, None = hidden. The [API contract](../../server/docs/protocol/analysis.md) owns classification and importance semantics; [demo examples](README.md#importance-examples) only illustrate them.

Categories toggle independently, combining with OR within a dimension and AND across dimensions. All types and High/Medium/Low start enabled; None starts disabled. Adjacent select-all/deselect-all actions affect both dimensions.

- Show no permanent complete-workspace counters in the header. Selecting the workspace root provides an on-demand overview under current filters.
- The sidebar count is matching/total files, retaining the complete denominator. Folder totals, including the root, cover all matching descendants regardless of expansion. Never present filtered totals as the complete workspace change.
- Changes-line totals labeled Shown count matching files with no collapsed ancestor, once each, excluding folder aggregates. Recalculate on expansion/filter changes. Shown hover/focus help explains that collapsed descendants are excluded and scrolling is irrelevant.

Removed and added lines occupy consistently right-aligned left and right numeric columns; blank zeros retain their space. Binary changes and pure renames may lack line counts. Change counters have no tooltips.

A right-aligned folder-with-plus/minus toggle in the second filter row controls ordinary folder line counters, hidden by default. Its accessible name and hover help are Show folder counters. Reserve hidden counter space to align signal columns. File and repository counters always remain visible, with subdued repository aggregates. Persist the preference in LocalStorage when available in prototype and production.

This presentation-only preference does not affect filtering, expansion, Shown, or folder-detail totals. Stronger file and Shown counters distinguish file changes from subdued folder aggregates. Signal tooltips, control help, and the Shown explanation remain available.

### Markdown size indicator

Show a quiet KiB size indicator immediately after eligible Markdown filenames (`.md`, case-insensitively), formatted to one decimal place (UTF-8 bytes divided by 1024):

- For modified or renamed files with a change that rounds to at least `0.1` KiB, show the baseline size and signed change without spaces (`23.4+0.7` or `12.6−1.8`).
- For added files, deleted files, unchanged files, and modifications whose change rounds to `0.0` KiB, show the single KiB size (`3.2`) — using the current size for additions and the baseline size for deletions or unchanged/minor-change files. Change color already distinguishes added, deleted, and renamed entries.
- Show `—` when size is unavailable.

Keep the indicator visible when long filenames truncate and expose the full KiB meaning separately to assistive technology without changing the selection name. Only file rows carry this indicator; folder counters and summaries remain line-based.

### Folder overview

Selecting a folder shows its workspace-relative path in the existing header and a Context section above a Type-by-Importance matrix.

The matrix's All x All cell supplies matching file/line totals without a separate summary row. When filters exclude files, show `M of N files` beside the matrix title, with hover/focus help explaining matching/complete scopes and expansion independence. Omit it when all files match, except an empty matrix retains `0 of N files`. Counts include nested repositories and ignore expansion; folder pages have no Shown total.

Context separates repository identity from Forge guidance:

- Display server-provided application order, including workspace parents and shared ancestors once; do not infer inheritance from folder ancestry.
- Label sources Workspace parent, Workspace, Project parent, and Project folder, visually distinguishing Workspace. Include every entry without current-status labels and label base/current sides separately when ownership differs.
- Rootless guides have no folder root. Guide-name hover/focus help shows the guide directory; help beside Forge guidance explains ordering.
- Roots are workspace-relative, displaying `.` as Workspace; outside guide directories may be absolute. Available roots select folders without toggling, including unchanged registered roots without tree rows or invented changes. Missing side ownership is explicit.
- Context ignores filters and excludes codebases merely nested beneath the selection.

For the matrix:

- Show each matching intersection as file count / added lines / removed lines on one line, explained by matrix-title hover/focus help rather than a legend or repeated noun.
- Use equally weighted, informational Type rows and Importance columns. All is the first row and data column, supplying per-importance, per-type, and complete matching-subtree totals.
- Omit categories with no matching files, but retain those containing only binary changes or pure renames. Nonempty cells show explicit +0/-0, distinguishing files without line changes from empty intersections.
- Explain a matching set with no line changes. A fully filtered-out set shows no matching changes while retaining its complete denominator.
- The matrix does not change global filters. Retain the signal panel's filtered-out sources and reveal actions. Do not duplicate the tree as a descendant file list or aggregate diff excerpts.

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

Ctrl+Click selects and copies the workspace-relative path without deselecting an already selected item. Pressing ``Shift + ` `` (bound to the physical Backquote key so it works across keyboard layouts, including non-Latin layouts) copies the workspace-relative path of the currently selected file or folder without opening dialogs or moving focus; it is ignored while a modal dialog or text input is active and does nothing when nothing is selected. Repository roots copy their workspace-relative root, including `.`. Successful copies are silent and stable in layout; clipboard failures remain visible. Keyboard help pairs implemented gestures with actions and targets, including ``Shift + ` ``, recursive disclosure, and focused-divider resizing.

Workspace-relative paths provide identity across nested repositories, copied references, and signals. The single-line file header emphasizes the filename and contains the three-mode switch (`Unified`, `Split`, `View`), without counters or repeated repository labels. Rename-source, deleted-baseline, and binary/metadata explanations belong below it.

`View` displays the full file content rather than a diff:

- For modified, added, and renamed text files (including metadata-only renames with no diff hunks), `View` shows the current file content.
- For deleted text files, `View` shows the baseline content with an explicit notice explaining that the file was deleted.
- For Markdown files (`.md`), `View` provides a secondary `Rendered` / `Markdown` toggle, defaulting to `Rendered` (formatted read-only Markdown supporting GFM and frontmatter) while allowing a one-click switch to raw `Markdown` source. The primary mode (default `Unified`) applies to all files. Forge remembers both choices across reloads and returns to the same server, independently for each browser origin.
- Binary or otherwise unavailable files retain their explicit non-text explanation.

Each header path segment copies the workspace-relative prefix through that segment on click or Enter/Space, without navigating. Dragging selects text normally rather than copying. Use a text-selection cursor, restrained hover emphasis, and compact hover/focus help showing the copied prefix plus short Click / Drag instructions. Long paths scroll horizontally without hiding selectable segments.

Long diff lines wrap in unified and split layouts, preserving indentation and breaking unspaced tokens. Line numbers and change markers align with the first visual line.

Filtering retains a meaningful selection even when hidden from the tree, with an explicit notice. Refresh retains meaningful navigation/presentation state and explains a disappeared selected file.

## Multi-file review draft

A developer reading a change can collect several observations before asking one local agent to act on them. Keep one unsent review per workspace across files, repositories and comparisons. Neither the file being read nor the agent being watched determines the scope or destination of an existing draft.

### Collect and resume

- Offer a comment on individual source lines in Unified, on either side of Split, and in raw View (including Markdown source and deleted-file baselines). Do not offer it on rendered Markdown, missing content or nontext summaries. Keep normal code selection and copying independent of commenting.
- Preserve the exact comparison, observed revision where available, workspace-relative file, base/current side, line number and quoted source text. Identify synthetic plan content explicitly. Two sides with the same line number are distinct. Reopening the same reference edits its note.
- Default to the after side for shared lines in Unified. Respect an explicit side in Split, removed lines and deleted-file baselines. Only mark the before side in the draft and outgoing message. Reserve ordinary `path:line` references for the after side so an agent reading Working Changes can open the file directly without mistaking an old line number for a live one. Retain the comparison even for after lines: historical and synthetic content need not match the checkout.
- Include nonblank text in the draft as it is typed. Finishing the inline edit returns to reading; it never sends. Make collected comments visible at their lines and allow editing or removal. Preserve unfinished text, overall message and recipient through view and workspace switches and reloads. No scroll restoration is required.
- Keep the workspace's comment count and a route to the draft available outside the file viewer, including with the sidebar closed. Keep the diff at its normal reading width while collecting feedback.

### Check and send

- Show all comments grouped by comparison and file, even if filtered out of the tree. Allow editing, removal and a jump back to each cited line. A jump restores its source and a suitable reading mode. If the original target cannot be established after changes, retain the quotation and explain the mismatch rather than silently attaching it to new code.
- Allow one optional overall instruction. Copy the complete review as one readable message without clearing it, even without agents. Include the overall instruction once, then numbered comments with unambiguous source references and quotes. Require at least one comment; independent prompts belong in Agent.
- Start with the first local agent in native order. Show the recipient and allow explicit changes. Bind to the actual session identity, not its name or position. Never substitute a different recipient if one disappears. Missing discovery or an unavailable recipient must not prevent drafting.
- Send only the complete review, once, without opening a terminal first. Recheck the target before submitting. Working is not a rejection. On failure retain the draft; if delivery is uncertain, suggest checking the terminal before resending. Never retry automatically. Only accepted submission clears the submitted content. Offer a direct route to that agent without implying a turn started or finished.

## Rendering and prototype boundaries

The intended renderer provides unified/split diffs through Pierre (`FileDiff`), full-file code and raw Markdown viewing through Pierre (`File`), and rendered Markdown preview through a safe read-only Markdown renderer (`react-markdown` with GFM and frontmatter support), with explicit explanations for binary, metadata-only, and other nontext changes. Full-file viewing remains read-only; in-browser editing is outside this design. The prototype illustrates only part of this behavior. Initial-load, retry, context-expansion failure, full-file loading, and refresh reconciliation remain application requirements whose full interaction design is not established by demo scenario switches.

Category filters and tree navigation provide selection. File/directory transitions retain one canonical entry: count its own change and descendants once while preserving both-side ownership and selectable identity.
