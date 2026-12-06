# Workspace navigation

This contract applies the shared [UiSpec](UiSpec.md) invariants to destination navigation, current-issue context, and production switcher states.

## Destinations and availability

Show configured destinations in one horizontal row with overflow under More. Do not wrap, abbreviate, or reorder names. More lists every destination in registration order, including visible entries, and identifies the current workspace even when its tile overflows. Navigation creates no browser-owned favorites.

Selection and availability remain visually independent. Availability is the hub's last observation, not agent readiness or guaranteed browser reachability. Distinguish reachable, unavailable, unknown, and stale in accessible names and complete-list status text, without tooltips on switching controls. Unavailable destinations remain actionable. Activation follows the configured URL in the same tab without transferring the selected review path.

## Current-issue orientation

Show the active server's selected issue directory immediately right of the workspace controls to identify the current devbox's work without an external tracker.

- Label the current-issue control with the server-provided directory, not a tracker link. Use workspace-relative paths inside the workspace and absolute paths outside. Do not separately display issue ID or use tracker URLs, external lookups, IssueSpec parsing, or additional browser metadata.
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

Keep all registrations, including duplicate URLs, in central order. Mark current registrations by exact normalized equality with the browser page's base URL: exclude review query/fragment and normalize trailing slash while preserving origin, port, and path distinctions. Do not infer equivalent hostnames or match workspace names. Highlight every match and emphasize More when a matching tile overflows. Without a match, retain actual workspace identity, including generic fallback and identity-error recovery.

Use compact header-local content, without prescribing a state-machine framework or component per state:

- Local inspection loading: quiet loading label, distinct from workspace loading.
- No selected hub: quiet `Switcher not configured` help plus actual workspace identity.
- Initially unavailable configuration: compact warning with diagnostics.
- Selected hub with no learned list or error: quiet waiting-for-hub-list label.
- Successful empty list: quiet no-configured-destinations label, not failure.
- Hub or inspection failure without a list: compact warning/details; review remains usable.
- Hub failure with a retained list: keep destinations actionable and show source warning separately from entry availability.

Failure help explains workspace Refresh or page-reload recovery without another action button. The API owns source status and effective staleness. Hub failure does not make every entry unavailable; the browser neither recomputes remote freshness nor turns the initial snapshot into live status.

A new server may await its first hub fetch until explicit Refresh or page reload. Observations and stale flags may age unchanged until that inspection; the browser does not synchronize snapshots in the background.

The HTML example shows `bico` through `bico5`, with an optional mixed-availability scenario. Activation previews navigation while retaining the `bico` fixture. Source configuration, hub failures, and production page-load observation policy remain outside the demo.
