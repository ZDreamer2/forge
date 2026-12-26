# Server hub API

Detailed contract for `/server-hub/*` inspection and hub reload reconciliation.
Use with the [Workspace Server API](overview.md), which owns shared HTTP
access/failures and general `POST /configuration/reload`. Paths are relative to
`/api`.

Both inspection endpoints support GET and HEAD (`Allow: GET, HEAD`), reject query
parameters with 400 `invalid_request`, apply the shared access checks (server-to-server
requests omit Origin), and return immediate snapshots without starting or waiting
for network requests.

Hosting and selecting a hub URL are independent, without relaying, list
aggregation or self-registration. A host needs its own URL configured to consume
itself; hosted data is never a fallback for absence or fetch failure.

## Inspect hosted server hub

On an explicitly activated host, `GET /server-hub/servers` and HEAD return the
current snapshot; other servers return 404.

Success returns 200 `{servers: [...]}` in accepted registration order. Each entry
contains `id`, `name`, `url`, `workspaceRoot` (canonical absolute path observed
from the last reachable `api/workspace` probe, or `null` before reachability) and
`availability`:

- `status`: `unknown`, `reachable` or `unavailable`, from the last completed attempt.
- `checkedAt`: ISO timestamp of the last completed attempt, or `null`.
- `lastReachableAt`: ISO timestamp of the last successful identity probe, or
  `null`; retained on failure.
- `error`: sanitized diagnostic of at most 320 characters on failure, otherwise `null`.
- `stale`: true before any completed attempt or when `checkedAt` is over 90 seconds
  old. Initial unknown observations have null timestamps and error.

Availability probes GET `api/workspace` relative to the registered base URL.
`reachable` requires a successful JSON workspace identity with string root/name
and a `repositories` array; discard remote identity payloads. Reachability proves
neither browser reachability nor agent readiness. Probes preserve base paths,
follow no redirects, omit Origin and application credentials, and enforce a
three-second total deadline and 64-KiB decoded-body limit.

Probes begin after listening and on target changes, with at most four in flight.
Ordinary rounds begin 30 seconds after the prior round settles. Name-only edits
preserve observations; URL changes reset them; removal cancels work. Superseded
results cannot replace current observations.

Missing or empty configuration yields an empty list. Initially invalid
registrations return 503
`{error: {code: "internal_error", message: "Server hub registrations are unavailable; repair configuration and reload"}}`.
Repair plus explicit reload recovers; workspace review remains usable.

## Inspect selected server hub

Every workspace server exposes `GET /server-hub/selection` and HEAD, returning an
immediate 200 diagnostic snapshot `{source, servers, lastSuccessAt, error, stale}`:

- `source`: `{status: "unconfigured" | "configuration-unavailable" | "selected", url: string | null}`.
  Only `selected` has a URL. Accepted absence means `unconfigured` (including on
  hosts); initially rejected URL configuration means `configuration-unavailable`.
- `servers`: the hosted endpoint's ordered registration/availability vocabulary,
  or `null` before a successful fetch for this source (a successful empty list is `[]`).
- `lastSuccessAt`: canonical ISO timestamp of the consumer's last successful
  fetch, or `null` before success.
- `error`: current bounded diagnostic, or `null`. Unavailable configuration has a
  diagnostic; a selected source awaiting its first response MAY have none.
- `stale`: false for `unconfigured`; true for `configuration-unavailable`, before
  first success, on current fetch failure, or more than 90 seconds after
  `lastSuccessAt`.

Unconfigured and configuration-unavailable snapshots have null `servers` and
`lastSuccessAt`. A later fetch failure preserves learned data/time and marks it
stale. Effective entry `availability.stale` is the host's flag OR local-list
staleness. Host observation times remain unchanged: the host owns probe-age
assessment and the consumer owns cache age using its own clock, without comparing
remote timestamps to local time. Fetch failure describes the selected source, not
unavailable status for each registration.

Changing or clearing the accepted URL immediately discards learned data and
cancels superseded requests. Rejected reloads retain the accepted selection.

A selected consumer GETs `api/server-hub/servers` relative to its accepted base
URL, preserving base paths, omitting Origin and credentials, and refusing
redirects. It fetches after listening and refreshes 30 seconds after each settled
attempt (including failure and empty success), owning at most one fetch and one
timer. One three-second deadline covers headers and streamed decoded body,
limited to 1 MiB. Wrong media type, malformed UTF-8/JSON, non-success HTTP or
incompatible payloads produce fixed diagnostics of at most 320 characters,
without remote bodies or raw transport errors. Inspection and workspace review
remain usable throughout.

The whole response is validated before acceptance:

- Require at most 64 entries with unique ASCII slug `id` (128 UTF-8 bytes),
  literal nonblank `name` (256 bytes) and normalized HTTP(S) base `url` (2048
  bytes raw and normalized) without credentials, query, fragment, whitespace or
  backslashes. Duplicate URLs are allowed.
- Require all `availability` fields: known `status`, boolean `stale`, nullable
  canonical ISO timestamps and nullable `error` of at most 320 characters.
  `unknown` has null timestamps/error and `stale: true`; `reachable` has equal
  nonnull attempt/success times and null error; `unavailable` has nonnull attempt
  time and error, with optional prior success time no later than that attempt.
- Ignore additional fields; missing or mistyped required fields reject the whole
  list.

## Reload reconciliation

`POST /configuration/reload` serializes concurrent reloads and returns without
waiting for availability probes or selected-hub fetch completion.

- On an active host, reload applies the accepted `servers` registration list even
  when another concern rejects; rejected registrations retain the live list.
- Reload applies the accepted `serverHubUrl` selection even when another concern
  rejects, draining superseded fetches before returning. An unchanged selected
  URL preserves work and observations without forcing a refresh.
- Reload cannot toggle hosting.
