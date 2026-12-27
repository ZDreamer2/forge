# Workspace navigation

This contract applies the shared [UiSpec](UiSpec.md) invariants to destination navigation, current-issue context, and production switcher states.

## Workspace and agent selection

Separate two reasons for leaving the current view:

- Workspaces: show configured destinations in registration order. Highlight the current workspace. If it is not registered, show it first without adding a registration or implying hub reachability. Choosing a workspace resumes its own last view and selection in this tab, never the source workspace's path. With no saved location, open Working Changes.
- Agents: show workspace, native tab name, agent kind and activity across workspaces. Put agents needing input first without reordering local session tabs. Choosing an agent opens that workspace and terminal directly. Keep the active workspace and selected agent distinct. If a target is gone, retain unsent work and require a new choice rather than redirecting to another terminal.

Tier 1 summaries are independent of agent activity and hub reachability. Show the issue directory's final name as a single line of plain text below the workspace name. Both resume the workspace. Strip a leading number and hyphen only when a name follows (`30740-SeriyaDorabotok3Po` becomes `SeriyaDorabotok3Po`). Truncate long names with an ellipsis, expose the full label on hover and keep `(stale)` visible for stale context. Distinguish no selection, unavailable issue context and an unavailable workspace summary.

In the sidebar, show the largest known outgoing commit count across participating repositories only when positive (`↑ 3`). Flag partial or unknown results. Keep a separate disclosure beside the workspace control even when the maximum is zero or unknown. Expanding it lists only repositories with positive outgoing counts, in declaration order, with paths, counts and comparison bases. Explain unavailable counts separately, not as repository rows or zero counts. If all counts are known and zero, say `No outgoing commits`. Toggling details neither navigates nor dismisses the overlay. Use no counter tooltip.

Use the same activity indicator for a workspace as for its highest-priority agent across all local sessions, not just the selected one. Rank core states in attention order: blocked `!`, error `×`, done `✓`, working `◔`, idle `○`. Break ties by workspace order, then native tab and pane order. Reserve a blank slot for confirmed absence; show `?` for failed discovery and name the affected workspace and reason under Agents. Neither condition means the workspace server is unreachable.

Availability is the hub's last observation, not agent readiness or guaranteed browser reachability. Distinguish reachable, unavailable, unknown and stale independently of selection and agent activity. Keep unavailable destinations actionable. Allow resizing navigation independently of the change tree. Remember each preferred width separately, constrained by available reading space. Collapsing navigation gives more space to the active view without changing it or losing the preferred width.

## Switching from the header

Keep the active workspace name available as a switcher across views, even when the sidebar is collapsed or hidden. Use the first current registration's name from Workspaces: several checkouts can share the same project name. If none matches, use the local workspace identity, falling back to `Workspace` only when unknown. Keep the checkout root available on hover.

Offer the same destinations, order, current markers and resume behavior as Workspaces. Include activity, issue names and exceptional availability to help distinguish destinations, but leave outgoing commit details and individual agents in the sidebar. Opening the list does not refresh data or expand the sidebar.

Start keyboard navigation at the current workspace. Arrow keys move focus; Enter selects. Escape returns focus to the workspace name. Choosing the current workspace or dismissing the list leaves the review unchanged. Keep Refresh and issue selection separate from switching workspaces.

## Workspace views and return

- Issue: switch between [Roadmap](#reading-the-roadmap) and Specification. Keep `IssueSpec.md` available as rendered Markdown even when the roadmap is missing or invalid.
- ChunkPlan: review the latest plan for the current issue. Explain missing plans. Keep synthetic previews distinct from actual changes.
- Changes: inspect Working Changes. Keep MR and Commits readily accessible as secondary comparisons.
- Agent: choose a local session, observe its read-only screen and address a message to the displayed recipient. Do not transfer a draft or retarget a review when switching sessions. Explain when no agents are available.

Allow keyboard search across views, workspaces and agents. Direct links and history take precedence over a remembered location. Returning to an existing review restores its comparison, selected file and unfinished comments, not a saved scroll offset. An explicit new comparison still starts without a file. Keep a route back to unsent feedback even outside the review.

## Reading the roadmap

Help the developer scan chunk titles and inspect details without losing their place. Use the server's interpretation of `IssueRoadmap.md`; the viewer does not independently classify or repair entries.

- Valid: start in Schema. Preserve document order, group nesting and authored chunk numbers even when out of order. Distinguish explicit `(DONE)` from planned work without inferring progress or an active chunk from the plan catalog.
- Keep group headings and chunk titles visible. Only numbered chunks with descriptive content expand. Start their details collapsed, and let the reader open each independently, including standalone chunks outside groups. Show the complete authored details beneath the title. Omit links to plans, verification and other references from Schema.
- Switch to Markdown to read the full authored document in the usual Markdown viewer, including nesting, formatting and references. Returning to Schema preserves open chunks.
- Invalid: show the reported problems and the rendered Markdown instead of a partial tree. Include source line numbers and let the reader jump to the corresponding item where available.
- Missing: explain that there is no roadmap yet and point to Specification. Do not present this as a validation failure.

## Current-issue orientation

Show the active server's selected issue directory alongside the active workspace to identify the current devbox's work without an external tracker.

- Label the header's current-issue control with the full server-provided directory rather than the shortened name in Workspaces. Use workspace-relative paths inside the workspace and absolute paths outside. Do not separately display issue ID or use tracker URLs, external lookups, IssueSpec parsing, or additional browser metadata.
- Keep long directories on one line without obscuring navigation or header actions; expose truncated directories on hover.
- Distinguish `No current issue` from `Current issue unavailable`. Selection does not guarantee the issue still exists.
- Read context on initial load.
- After failed reload or read, retain usable issue context but mark it stale and explain Refresh recovery. Successful configuration reload and issue reading clear the marker; never imply a retained path is freshly observed.
- Context belongs only to the active server; switching destinations must not attribute the previous server's issue to the new server.

## Switching the current issue

Switching issues changes a saved workspace setting. Open the chooser only on explicit click, tap, Enter, or Space, never hover or focus alone. Opening or dismissing it makes no change.

- Show the active developer's plans directory and immediate issue directories. Identify choices by exact workspace-relative directory and mark the current one when listed. No selection does not prevent choosing an issue. Distinguish empty from unavailable lists without guessing another developer's scope.
- Activating a different directory saves it directly. On success, close the chooser and update the header and ChunkPlan catalog while preserving the open comparison, selected file, and review URL, even when they refer to the previous issue.
- On save failure, preserve the last accepted issue and current review. Explain the failure in the chooser and allow retry or dismissal; dismissal returns focus to the issue control.

## Initial production integration

On initial load, read the server's selected-hub inspection using the existing manual/offline policy and ordinary query caching. Do not force exactly one request across remounts or eviction, poll, retry automatically, refresh on focus/reconnect or review navigation, or add switcher-specific Refresh/Retry controls. Explicit Refresh and page reload provide recovery.

Keep all registrations, including duplicate URLs, in central order. Mark current registrations by exact normalized equality with the browser page's base URL: exclude review query/fragment and normalize trailing slash while preserving origin, port, and path distinctions. Do not infer equivalent hostnames or match workspace names. Highlight every match. Once inspection settles, show the active workspace even without a hub or matching registration. Use its actual identity with a generic fallback and keep inspection feedback visible. Quick Open still lists only registered destinations.

Keep inspection feedback local to workspace navigation:

- Local inspection loading: quiet loading label, distinct from workspace loading.
- No selected hub: quiet `Switcher not configured` help plus actual workspace identity.
- Initially unavailable configuration: compact warning with diagnostics.
- Selected hub with no learned list or error: quiet waiting-for-hub-list label.
- Successful empty list: quiet no-configured-destinations label, not failure.
- Hub or inspection failure without a list: compact warning/details; review remains usable.
- Hub failure with a retained list: keep destinations actionable and show source warning separately from entry availability.

Failure help explains workspace Refresh or page-reload recovery without another action button. The API owns source status and effective staleness. Hub failure does not make every entry unavailable; the browser neither recomputes remote freshness nor turns the initial snapshot into live status.

A new server may await its first hub fetch until explicit Refresh or page reload. Hub observations and stale flags may age unchanged until that inspection.

Read Tier 1 summaries separately on initial load, after saving an issue and about every 30 seconds while the tab is visible, even with navigation collapsed. Explicit Refresh also requests a fresh local Git scan without waiting for summaries to finish. These reads do not refresh hub inspection or reload configuration. When the active server reports a changed issue, update the header, plan catalog and issue documents without changing the open comparison, selected file or URL.

Tier 2 agent activity updates independently of review, hub inspection and Tier 1. In a visible tab, read the active workspace every two seconds and the aggregate every five seconds, even with navigation collapsed. Review Refresh neither triggers nor waits for these reads. Show known agents without waiting for the hub or a slow peer. Report incomplete coverage instead of claiming there are no agents when a registration is missing from discovery. The production Agents list is read-only until session targeting is available; Quick Open does not yet include agents.
