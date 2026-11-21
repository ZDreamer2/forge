# Current-issue context

`resolveCurrentIssue(workspaceRoot, selection)` is a pure, tracker-neutral
interpreter of an `IssueSelection` observation. App supplies the configuration
owner's latest `observeCurrentIssue()` result on each HTTP inspection. The
component imports no configuration vocabulary and has no factory or lifecycle;
it performs no I/O and retains no state. It does not interpret storage formats,
reload protocols, IssueSpec or directory existence.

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
