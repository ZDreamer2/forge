# GitLab MR review submission

`createGitLabMrReview` owns the write lifecycle. The [HTTP contract](../../../../docs/protocol/changes.md#submit-a-gitlab-merge-request-review) defines the client’s recovery decisions. Do not retry a write, roll back publishable drafts or let a failed optional action turn confirmed comments into a retryable batch.

## Admission and cancellation

The route checks JSON shape. `prepareReview` validates anchors and maps both paths against the startup declarations before checking credentials. These are historical Git keys, not files to open. For `.` the Git root can be above the workspace; nested boundaries exclude both declared aliases and their canonical locations. Live binding through `gitlab-access` then checks the checkout and resolves the **current** approved fetch origin, not a project supplied by the UI.

A comment-bearing review holds an in-process project/IID reservation through completion. Action-only requests never touch the draft queue. The reservation cannot exclude other servers or a GitLab browser session. `close()` closes admission, aborts active work and drains it. Disconnect and shutdown interrupt the caller; internal timeouts return a delivery outcome based on the last operation attempted. Never forward upstream error bodies or transport exceptions to the client.

## Publication boundary

GitLab 19.6 publishes the user’s whole pending queue. Check it before creating anything, then require a confirmed non-bot user. GitLab’s [publication service](https://gitlab.com/gitlab-org/gitlab/-/blob/v19.6.0-ee/app/services/draft_notes/publish_service.rb) deletes failed drafts for bots; their absence would give false confirmation. Keep the saved version separate from the displayed merge preview: only matching versions with complete saved SHAs are candidates for inline upload. Preserve both coordinates when known; do not infer a paired line from a raw view. Only position-specific refusals—or inline drafts GitLab 19.6 accepts with `line_code: null` and immediately deletes cleanly—may join the known fallbacks in the general draft. Escape generated path and source lines so quick actions remain a choice of the comment author.

Record each distinct draft ID before continuing. A successful `bulk_publish` can leave failed drafts behind, so exhaust the bounded draft listing and check those IDs before reporting success. This is evidence of removal from the queue, not an atomic publication guarantee. Any ambiguity stops the optional action.

Recheck open state after publication, which can itself run quick actions. Approval requires the head verified before upload, never a newer SHA. Marking draft needs the fresh title and draft flag. A post-publication action failure belongs to `actionStatus`, not the outcome of the published comments.
