# GitLab access guide

`gitlab-access` supplies the shared GitLab boundary for read-only `comparison`
and write-capable `gitlab-mr-review`. It owns neither a review session nor an MR
workflow. Callers decide what to request, when to stop and how to report failures.

## Project identity

Parse the configured canonical HTTPS origin with `parseGitLabOrigin`. Bind a
single declared repository using `bindProject` before constructing API URLs.
The binding checks the live checkout and Git's effective fetch origin, including
`insteadOf` rewrites. A matching SSH remote identifies a project, not the HTTP
endpoint. `gitLabProjectApiUrl` uses the configured origin and encodes the whole
bound project path as one segment; it returns no trailing slash. Never construct
an authenticated request from a client link or the remote URL itself.

An unapproved or absent origin returns no binding. `unavailableRepository`
recognizes missing or out-of-scope checkouts. Callers translate `GitLabOriginError`
and other probe failures locally. Multi-repository link matching, ambiguity across
checkouts and pin revalidation stay in `comparison`.

## HTTP and saved versions

`gitLabRequest` sends one request with `PRIVATE-TOKEN` and rejects redirects.
The caller supplies a byte limit and an abort signal covering fetch and body
reads. Comparison shares one deadline across version discovery and optional
merge previews; review submission owns per-request and overall deadlines.
There are no automatic retries, especially after an ambiguous write.

Both success and error JSON require bounded, valid UTF-8. A 204 succeeds with
`undefined` data. Other successes expose `x-next-page` as `nextPage`. Failures
retain the HTTP status when the body is malformed or too large; transport failure
or cancellation returns status zero. Only parsed error data is available for
classification. Treat all peer data as private and untrusted: do not forward
responses, tokens or transport errors into diagnostics.

`parseLatestSavedVersion` checks only the first entry of `versions?per_page=1`.
It accepts a positive safe ID, full lowercase base/head SHAs and an optional
start SHA. A missing or null start does not invalidate a saved diff but cannot
supply an inline review position. Never substitute an older valid entry or a
computed merge preview for GitLab's latest saved version.
