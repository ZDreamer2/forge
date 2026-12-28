# Forge interface design sandbox

Open the sandbox in either mode:

- HTTP: [run Forge from this checkout](../../README.md#run-the-source-server) and open `/prototype/` on its printed address. Reload to see source edits without rebuilding. Published packages omit the preview.
- Local file: open `index.html` directly; no installation, build or server is needed.

Both modes use bundled assets and fictional workspace data; the page does not inspect your checkout. The workspace-first shell is a design preview, separate from the live Forge UI at `/`. When changing the prototype chrome, compare it with the live UI at the same viewport and zoom.

[UiSpec](UiSpec.md) explains the intended experience, behavior, and rationale. [DesignDecisions](DesignDecisions.md) retains concrete presentation and asset notes.

## Explore the demo

- Start at [TenderList.tsx](./?file=src/Modules/Tender/Components/TenderList.tsx) over HTTP or select it in Changes. Hover the added line 21 and use **+**. Start typing, click `bico3 / Planner` in Agents, then click `bico` under Workspaces. The file and unfinished comment return. **Done**, Escape or Ctrl/Cmd+Enter collapses the note without sending it.
- Add another comment in `EmptyState.tsx`, then open **Review** at the right of the view row. Edit either note, click its line to revisit the code, or add an overall request. **Copy review** copies one numbered message without clearing it. Choose a local recipient, **Send review**, then **Open agent** to inspect the simulated submission. Try `bico3 / Planner` as a blocked recipient in `bico3`, or `bico5` to draft without agents.
- [Start in bico4](./?workspace=bico4&view=issue), collapse the sidebar and click **bico4** to the left of Refresh. Choose another workspace, then return to `bico4` from the same dropdown. Try the arrow keys and Enter, or Escape to cancel. The sidebar stays collapsed.
- Workspaces show the highest-priority local agent activity, the largest outgoing commit count (`↑ 3`), and the issue name. Expand a counter to see only repositories with outgoing commits. The Git examples are fixtures; no remotes are queried. Click the workspace name or the issue name below it to resume that workspace. Narrow the sidebar to see long names truncate; hover to read the full issue name. Agents open specific simulated terminals. Switch local sessions to check unsent messages; Send only echoes the latest message in this demo and changes the fixture activity. `bico5` starts without an issue or agents.
- In [#30740](./?workspace=bico4&view=issue), expand standalone chunk 13. In the [traveling library demo (#90001)](./?workspace=bico2&view=issue), expand chunks 01 and 02 to read longer notes. Switch to Markdown for the complete rendered document and back to Schema; the same chunks stay open. [Archived #30476](./?workspace=bico&view=issue) shows non-numeric reading order.
- These examples assume the default issue selections. If you have a different issue saved, choose the example by number in the header. Choose `30761-GeographicTenderSearch` for an invalid roadmap and click an error to focus the affected item in the Markdown viewer. Choose `30419-WorkspaceNotes` for no roadmap. Specification works in both cases.
- Use Issue, ChunkPlan, Changes and Agent directly. More opens MR or Commits. Quick open (`Ctrl+K`) filters views, workspaces and agents; use arrows and Enter to choose. Drag either sidebar divider or use Left/Right while focused to adjust its width. Preferences persist independently; double-click to reset a divider. Collapse the global sidebar for more review space.
- Click **ChunkPlan** to open the latest plan (`#30476 / 05`). Under **More → All ChunkPlans**, select `04` for synthetic create/update/delete patches and a missing baseline in `old-plan-notes.md`. Try changing the Issue selection example and using Refresh workspace to see the picker with no current issue or no plans.
- Choose **More → Merge request** and paste a GitLab merge request link, or use an example button to fill one. `!42` opens a review, `!503` shows a recoverable pane error, and `!404` lets you try changing a failed comparison. Submit an empty or invalid link to see field validation. **Refresh workspace**, beside the active workspace name, simulates a newer diff and applies any pending issue-selection example. Back/Forward and reload restore comparison and file identity; Escape cancels the picker.
- **Changes** returns to Working Changes in one action. **Commits** opens a repository picker with **Single commit** and **Range** modes. Try the example buttons, or enter `0f1a2b3` in Single commit for the root-commit example. Switch to Forge to see a changed file in the nested repository. Open **Moving range**, select a file, and use **Refresh workspace** to simulate a changed ref. **Missing ref** opens a recoverable error; use **Change comparison → Commits** to edit the retained inputs. Cancel and Escape leave the review unchanged; Back/Forward and reload restore the URL selection.
- Successful path copies show timed info; a newer MR diff shows a timed warning. The **Refresh failed** working-changes example shows a persistent error with Retry. Hover or focus a notification to pause its timer, or dismiss it with ×. Picker validation and unavailable comparisons or plan files stay local to the affected pane or control.

- Enable **Show mixed workspace availability** in the information menu to see unavailable, unknown, and stale examples. These do not simulate actual connectivity failures. Narrow the window to try opening the sidebar over the review.
- Click the issue path beside the active workspace name to open **Switch current issue**. Hover alone does not open it. Open a file from `#30476` first, then choose `30510-TenderReview`: the header and ChunkPlan menu change, but the open file and its URL do not. The prototype remembers choices in browser storage, not in Forge's configuration.
- In the information menu, check **Fail the next issue switch** to try a failed save and Retry. Choose an **Issue selection** example and click **Refresh workspace** to simulate an external change: normal directory, long absolute directory, no selection, unavailable configuration, or a retained stale selection. Long paths truncate with their full value on hover.
- Toggle file types and importance categories. The None importance category starts disabled; all types and High/Medium/Low start enabled. Select-all/deselect-all icons affect both dimensions.
- Explore one workspace tree: the `bico` root (workspace-relative path `.`) contains the nested repository at `library/tools/forge`, marked with the repository icon. Filters prune all empty branches, including repository roots; ancestor summaries include matching nested-repository files once.
- Select files or folders; click the selected name again to clear selection. Ctrl+Click selects and copies its workspace-relative path.
- Low/None-only matching branches start collapsed; branches containing Medium/High changes start expanded. Filter changes preserve established expansion choices.
- Use the right-aligned Folder counters toggle in the second row of filter actions to show ordinary folder totals, hidden by default with their space reserved to keep signal columns aligned. File and repository counters stay visible. The preference survives reloads through LocalStorage; the toggle still works if storage is unavailable.
- Use disclosure arrows or the collapse/expand icons beside Changes. Ctrl+Click a disclosure to expand its entire matching subtree without selecting or copying. Shown counts line changes in matching files exposed by expansion, not the scroll viewport; hover or focus its label for an explanation. Folder counters always include all matching descendants.
- Hover or focus a bordered `c` beside a folder name to see its codebase and guide directory. Repository roots use the colored folder icon without a separate badge.
- Select a folder for Context and the Type-by-Importance matrix. Context separates the repository from explicit guide composition, including workspace parents; hover or focus guide names for their directories. Root links select their folders. All totals come first in the matrix; a filtered file count appears inline beside its title. Hover or focus the title for cell-value help.
- Path segments use a text cursor, quiet hover tint and short Click / Drag help. Click a header path segment to copy the workspace-relative path through it, or focus it and press Enter/Space. Drag to select text normally; long paths scroll horizontally.
- Resize the changes sidebar by dragging the divider or focusing it and using Left/Right. It can exceed 600px when the window leaves room for the viewer; its width is restored from LocalStorage on subsequent visits.
- Markdown files show KiB size indicators directly after the filename: `WorkspaceReviewGuide.md 23.4+0.7` (growth), `review-checklist.md 12.6−1.8` (shrinkage), `tender-search.md 6.4` (unchanged rename), and `legacy-workflow.md 8.5` (deleted). Enable None to see the added `DesignNotes.md 3.2`. The 100-file scenario also includes a tiny-change example (shown as a single KiB figure without `+0.0`) and an unavailable `—` example. No other file types, folders, repositories or Shown summaries show size indicators. Size fixtures are authored independently from line counts and excerpts.
- Switch between `Unified`, `Split`, and `View`. `TenderList.tsx` includes long text and an unbroken URL to demonstrate wrapping; `View` shows full file text (and shows baseline content with a notice on deleted files like `LegacySummary.tsx` or `legacy-workflow.md`, as well as readable content on unchanged renames like `tender-search.md`). On Markdown files, `View` defaults to **Rendered** (with frontmatter, GFM tables, task lists, callouts, and code blocks) and includes a compact **Rendered / Markdown** toggle for raw source.
- Press ``Shift + ` `` (works on both EN and RU keyboard layouts) to copy the currently selected file or folder path; check the keyboard icon for all shortcuts. Tree names and change counters have no tooltips; hover or focus signal icons for structured messages.
- Click a signal icon to open details below the main header. BiCo includes a warning on filtered-out plans; Reveal file enables the needed categories and expands its ancestors. Forge includes a direct repository notice and a located file notice.
- Use browser Back/Forward to revisit selections. The keyboard icon lists shortcuts.
- Open the information button for the Example menu: normal, 100-file, failed-refresh, and empty-workspace scenarios. Retry restores the normal example. Failure messages float without shifting either pane. The browser tab uses the Forge emblem favicon.

## Importance examples

These are authored fixture outcomes, not executable classification rules. Use the High/Medium/Low filters and folder matrix to inspect them:

| Example | Importance and scope |
| --- | --- |
| `src/Modules/Tender/styles/list.css` and Forge's `ui/src/review.css` | Low: global CSS suffix rule applies in both repositories. |
| `src/Core/Review/ReviewPolicy.php` | High: Bicotender Core path policy. |
| `src/Domain/Review/ReviewScope.php` and `src/Modules/Tender/Domain/Tender.php` | High: Bicotender Domain directories at different depths under `src/`. |
| `src/Core/Review/panel.css`, `panel.phtml`, and `src/Modules/Tender/Domain/Templates/panel.blade.php` | Low: global suffix rules take precedence over high-importance paths. |
| `library/vendor/example/Normalizer.php` | Low: Bicotender vendor path policy. |
| `TenderList.tsx`, `EmptyState.tsx`, and Forge's `WorkspaceHeader.tsx` | Medium: ordinary-code fallback. |
| Forge's `server/src/Core/ReviewPolicy.ts` and `library/vendor/example/Normalizer.ts` | Medium: Bicotender path policy does not apply in the independent Forge repository. |

Core/Domain folders containing High files remain expanded while their Low-only branches collapse by default. Tests remain Low and planning/lockfile examples retain None as separate illustrative annotations; those are not additional digest importance rules. The 100-file scenario retains these cases and fills the remaining rows with ordinary Medium files and Low test examples. No digest hidden/map-only modes are imported.

## Files and assets

- `index.html`: application shell.
- `favicon.svg`: existing application Forge emblem, reused for the browser tab.
- `styles.css` and `workspace.css`: review panes and workspace shell.
- `fixtures.js`: example changes and analysis signals across two repositories.
- `app.js`: HTML rendering and review interaction state.
- `switcher.js`: workspace and session fixtures, view navigation, quick open and per-workspace resume.
- `roadmap.js` and `roadmap.css`: roadmap schema, rendered document and diagnostics using simulated server results from `fixtures.js`.
- `comparison.js`: source picker, URL selection and comparison fixtures.
- `review.js` and `review.css`: line comments, workspace review draft, packet formatting and simulated delivery controls.
- `feedback.js`: floating messages, announcements and timing.
- `icons.js`: inline adaptations of local SVG assets.
- `fonts/`: JetBrains Mono 2.304 and its license, `OFL.txt`.
- `icons/`: Material Icon Theme assets, local adaptations, source revision, and license.

## Prototype limits

All workspaces run in one page and reuse the same change fixtures. Roadmap fixtures simulate parsed results and diagnostics, not parsing or validation. Both views use the same fixture data. The roadmap for #30740 is a snapshot, and #30476 is adapted from an archive. Other documents and terminal output are fictional. Review references use fixture line numbers, quotes and simulated snapshot labels, not real revision pins. Agent identities are workspace-local fixtures; the demo can illustrate a blocked send but not live eligibility checks or uncertain delivery. Saved view locations, issue choices and drafts use `forge-demo:` keys in local storage when available. No agent, server switching, live status or submission API is connected.

Types, importance, guide composition, tree construction, and analysis signals are authored fixtures; the page does not implement the production server contract. Line counts, character deltas and excerpts are authored separately. Unavailable fixtures exercise presentation, not a finalized server policy for character units, content limits or decoding.

Diff and code-view rendering have no syntax highlighting, aligned split rows, patch parsing, or real context loading; rendered Markdown uses a lightweight fixture renderer rather than a full GFM/Sanitizer pipeline. Refresh, failure, and empty states are demonstrations, not API integration. Commit refs, repository availability, and patches are fictional. Both repositories recognize `abc1234`, `abc1234^`, `0f1a2b3`, `master`, `origin/master`, and `origin/master~5`. A moving ref advances once per selection per page load; the prototype neither resolves Git objects nor simulates inconsistent server pins. Production retains the accepted API/data owner and uses Pierre (`FileDiff` and `File`) plus a read-only Markdown renderer.

Use the HTTP preview for browser automation that blocks local-file navigation. Prototype visual and fixture-interaction checks are not production application acceptance.
