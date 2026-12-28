---
edit-only-context: AI_DOC_PLUGIN/Formats/BaseDoc/BaseDoc.format.md
---

# Forge workspace UI

## Purpose

Help a developer supervise several workspaces, connect issue goals and plans to actual changes, and respond to an agent without losing an unfinished review. Repository boundaries orient one coordinated review rather than separate tasks.

This UiSpec owns shared review principles and routes feature work to detailed contracts. [Application architecture](../../docs/architecture.md) and the [server API contract](../../server/docs/protocol/overview.md), including linked detail contracts, own application boundaries and data semantics; issue specifications own delivery scope. [README](README.md) explains demo setup and limitations; [DesignDecisions](DesignDecisions.md) records presentation choices.

## Workspace experience

Keep the current workspace and issue clear across views. Make Issue, ChunkPlan, Changes and Agent directly accessible. Workspace selection resumes that workspace's last activity. Choosing an agent instead opens that particular session. Keep cross-workspace activity visible during review without dividing the reading area between a diff and a terminal.

## Review experience

The developer scans change size and distribution, filters by type and importance, then selects a folder overview or file diff. Warnings and notices direct attention independently of importance.

A dense tree combines navigation and summaries; the main area focuses on one selection. Favor scanning followed by focused reading. Keep repeated labels, ordinary status badges, and implementation explanations off the working surface; expose secondary information through tooltips and expandable details. Panes scroll independently, and compact rows retain name readability.

## Shared review contract

- Use one workspace-relative hierarchy across nested repositories. Workspace-relative paths identify selections, copied references, repository roots, guide roots, and signals; repository boundaries remain visible without splitting the review.
- The URL identifies the active comparison and selected path. Opening a new comparison clears file selection; returning to an existing review resumes its selection. History, reload and direct links restore URL state. Never show previous-comparison data under a new label.
- One explicit workspace Refresh coordinates comparison analysis, selected patch, workspace identity, local configuration, current-issue context, and switcher inspection. Their reads and failures remain independent. Review navigation does not poll or synchronize these observations in the background.
- Preserve meaningful comparison, selection, expansion, and presentation state across filtering and Refresh. Explain missing or stale content where it affects work, retain usable content after failure, and provide local recovery without silent fallback.
- Refresh status, navigation previews, validation, and clipboard feedback must not move panes or steal focus. Do not duplicate local failures in global notifications.
- The UI projects server-owned analysis metadata and signals; it does not decide source-code importance, infer Git directory operations, or create an alternative aggregation system.
- Review does not modify compared content. Switching the current issue changes only its saved workspace setting and preserves the open comparison, selected file, and review URL.
- Use the Forge favicon for browser-tab recognition.

## Detailed contracts

Read the contract relevant to the task instead of loading unrelated feature detail:

- [Comparison selection and review](ComparisonSelection.md) - ChunkPlan, Working Changes, MR, and Commits; dialogs, comparison URLs, Refresh, retry, and patch reconciliation.
- [Workspace navigation](WorkspaceNavigation.md) - Workspace and agent selection, view shortcuts, resuming interrupted work, current issue and availability.
- [Change review](ChangeReview.md) - Pane and tree organization, visual language, filtering and totals, folder overviews, signals, selection, diff presentation and [multi-file review drafts](ChangeReview.md#multi-file-review-draft).

A cross-cutting change may require multiple contracts. Keep each detailed rule in its feature contract and retain only its shared invariant here.

## Prototype and delivery scope

The prototype demonstrates this design, not production acceptance or exhaustive behavior. Its 100-file example exercises density, long paths, and coordinated repository changes without implying a file limit or normal batch size. Fixtures do not exhaust production topology, failure states, or browser behavior; installed-browser acceptance verifies the delivered application.

Review feedback and direct messages are separate drafts. The demo simulates terminal submission and interruption recovery, not live agent communication. Reviewed flags, checkpoints, interactive terminal controls, Git mutations and path search remain outside this design.
