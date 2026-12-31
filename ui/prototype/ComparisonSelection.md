# Comparison selection and review

This contract applies the shared [UiSpec](UiSpec.md) invariants to comparison sources, dialogs, URLs, Refresh, and patch observations.

## Source selection

Workspace navigation identifies the active comparison; the viewer identifies the selected file or folder. Start the change navigator with filters rather than repeating the source selector. Keep the specific plan, MR or commit identity visible during review, independent of the current issue.

Provide direct access to ChunkPlan and Changes. Offer MR, Commits and the full plan catalog under More, accessible by pointer, keyboard and touch. Sources needing input open a dialog.

- ChunkPlan opens the current issue's highest-numbered chunk plan directly. Sort numeric chunk directory numbers descending across digit widths, then ascending exact workspace-relative path; ignore filesystem modification time. All ChunkPlans lists the plans in the current issue for explicit selection. Explain an unavailable issue or plan catalog. Issue and chunk are labels; exact workspace-relative path identifies the selection. Menu scope does not invalidate an open or directly linked comparison. Mark plan patches synthetic so their hunks and counts cannot be mistaken for implementation changes.
- Working Changes is the input-free default; returning from another source takes one action.
- MR accepts a GitLab merge request link, not separate project and number inputs. Resolve it to a declared repository and repository-scoped MR number, which together identify the active MR. Focus the link field on open; Enter submits and Escape dismisses. Escape, Cancel, and successful submission return focus to the selector, which retains focus as the new comparison opens. Changing the review address dismisses a pending dialog.
- Commits reviews committed changes in one repository without touching the working tree or using a remote service. Offer only available declared repositories from the server, defaulting to `.` when available, otherwise the first. Explain when none are available. Keep the repository selected when changing modes.
  - Default to Single commit. Require one revision (or a pasted GitLab commit link, which resolves the declared repository and commit SHA locally) and explain that its baseline is the first parent, or the empty tree for a root commit, making merge-commit baselines predictable.
  - Range requires Base and Head revisions and compares directly from Base to Head without merge-base calculation. Explicit modes let future modes coexist without changing these inputs' meanings. Preserve each mode's drafts while toggling, but submit only active-mode inputs.
  - Accept commit SHAs, refs, and Git revision expressions such as `origin/master~5`; do not imply fetching or a commit log. Show syntax errors by input. If the comparison is unavailable, name the requested revision or ordered pair and offer Retry changes and Change comparison. Explain that missing Git objects can be fetched locally before retrying.
  - Focus the repository control on open; support keyboard mode changes, Enter to submit from a revision field, and Escape to dismiss. Preserve invalid drafts and focus the first invalid field on submission. Reopen active or failed comparisons with repository, mode, and requested revisions prefilled. Return focus to the selector on dismissal or submission. While reviewing, keep Commits, repository, and requested revision or ordered range visible rather than substituting resolved hashes.
- Configuring a source does not interrupt review. Commit only when the user opens the comparison. Cancel preserves the active comparison and file. Show invalid inputs beside their fields and preserve attempted inputs when reopening a failed comparison.

## URL and loading

The URL identifies the active comparison and selected path. Opening a new comparison starts at its overview. Returning to Changes or to the same latest ChunkPlan resumes that view's selected file. If the latest plan changed, opening it starts a new comparison; do not carry a file over from a different plan. Back, Forward, reload and direct links restore URL state. Never show previous-comparison data under a new label. If a selected file leaves the comparison, keep the comparison active and explain the absence in the viewer.

Keep initial load failure and recovery in the affected pane: retain the requested comparison, offer Retry and Change comparison, and never fall back silently. A missing ChunkPlan baseline is a file-level preview failure, not an empty patch or comparison-wide failure.

## Refresh and comparison recovery

Show Updating... beside workspace Refresh while it runs. Refresh re-reads the active comparison, selected patch, workspace identity, and local configuration, then updates issue context and switcher inspection independently of change analysis. Configuration and patch reads are independent; neither waits for hub fetches/probes. Page reload also picks up configuration, inspection changes, and recovery. No background polling or watching is required.

Disable Retry changes through analysis and selected-patch phases. When Refresh or Retry changes accepts a different MR version or resolved commit pair (including a new merge result for the same version), show a polite notice beside the comparison identity without moving panes or taking focus; initial load stays silent. Retain the requested comparison and path, explaining absent entries in the viewer.

Failed refresh leaves retained content visibly stale with recovery in the affected pane; file-level failure preserves usable navigation. If a file observation differs from the accepted MR diff or commit pair, withhold its contents and direct the user to workspace Refresh. If complete context differs from the accepted short patch, retain the short patch and offer Reload file.
