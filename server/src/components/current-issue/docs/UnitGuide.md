# Current-issue context and choices

`resolveCurrentIssue(workspaceRoot, selection)` is a pure, tracker-neutral
interpreter of an `IssueSelection` observation. App supplies the configuration
owner's latest `observeCurrentIssue()` result on each HTTP inspection. The
interpreter derives context from that supplied value alone and retains no state.

Available observations contain the accepted directory (`undefined` for absence)
and its stale flag; unavailable observations have no directory and are stale.
Configuration owns publication and recovery through reloads and writes. The
interpreter receives no reload notifications and keeps no second freshness flag.
Unexpected failures propagate to the HTTP error owner.

A selected issue has a string ID from a basename matching `digits-...` or `digits`
(leading zeroes preserved), otherwise null. Its Forge directory is
workspace-relative inside the workspace (`.` for its root), absolute outside it.
Naming conventions supply identity only, never tracker URLs or external lookups.
The HTTP owner maps this context to the browser-safe contract.

`createIssueChoices` owns the separate filesystem capability: `list` enumerates
immediate eligible directories under the configured developer scope, and
`canSelect` revalidates an exact path at save time using fresh workspace
containment and directory metadata. The interpreter can still describe manual
selections outside that scope. Configuration owns state replacement and the
accepted observation returned by the write. The [HTTP contract](../../../../docs/protocol/overview.md#list-and-select-issue-directories)
owns wire eligibility and failure semantics.
