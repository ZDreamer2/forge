# Forge application architecture

Forge interprets one authoritative workspace checkout and exposes it to browser and
CLI clients. Workspace interpretation and operations belong to the server; clients
own presentation rather than reconstructing repository participation or codebase
membership.

## Application boundaries

One package, `@zdreamer/forge`, and one root installation own dependencies,
aggregate acceptance and distribution. Its source boundaries are:

- `server/`: workspace authority, its public API contract, HTTP access and process
  lifecycle.
- `ui/`: the standalone React workspace review, owning browser presentation, data
  access, providers and recovery. Vite bundles it into the distributed package.

Server and frontend are distinct codebases with different runtime and verification
requirements despite sharing an installation. The UI imports only the server's
public `api-contract` entry: browser-safe wire vocabulary mapped from domain
results, with no server implementation or configuration exposed.
Workspace configuration is the `forge-workspace.yaml` registry Python Forge also
reads.

The [HTTP API contract](../server/docs/protocol/overview.md) and its linked detail contracts
own observable behavior; the [README](../README.md) owns configuration and
development commands.

## Server components

The map below is the baseline for server work. Components live under
`server/src/components/`; each new baseline component has `docs/UnitGuide.md` with
its design context.

| Component | Responsibility | Outgoing component imports |
| --- | --- | --- |
| `workspace-config` | Trusted authored workspace knowledge: registered codebases, declared repositories, display name and guide composition | None |
| `configuration` | Accepted user hub settings and workspace current-issue selection storage, with freshness observations and independent concern reload | None |
| `chunk-plans` | Bounded metadata catalog of immediate plans under the captured current issue; no plan parsing or comparison acquisition | workspace-repositories |
| `issue-documents` | [Bounded live reads](../server/src/components/issue-documents/docs/UnitGuide.md) of the captured issue’s roadmap and spec, plus structural roadmap validation | workspace-repositories |
| `current-issue` | Pure tracker-neutral interpretation of accepted issue observations and a separate filesystem capability for chooser eligibility | None |
| `server-hub` | Independent hosted observations and selected-hub consumption; background refresh and reconciliation | configuration (type-only) |
| `remote-window` | [Remote window](../server/src/components/remote-window/docs/UnitGuide.md): browser window SSE subscriptions and loopback navigation delivery/relay across hub peers | None |
| `workspace-repositories` | Observed participating repositories: startup resolution, status, path participation | workspace-config |
| `workspace-agents` | [Workspace agents](../server/src/components/workspace-agents/docs/UnitGuide.md): local Herdr App layout and terminal discovery, short-lived cache, local message submission and on-demand peer observations | None |
| `workspace-summary` | [Workspace summaries](../server/src/components/workspace-summary/docs/UnitGuide.md): coalesced local Git scans, local cache and on-demand peer reads | workspace-repositories; current-issue (type-only) |
| `workspace-tree` | Canonical tree vocabulary, ownership and derived review data | workspace-config |
| `gitlab-access` | [Shared GitLab access](../server/src/components/gitlab-access/docs/UnitGuide.md): approved project binding, bounded authenticated HTTP and saved diff version parsing | workspace-repositories |
| `gitlab-mr-review` | [GitLab MR submission](../server/src/components/gitlab-mr-review/docs/UnitGuide.md): validates reviews, publishes and verifies Draft Notes, and applies optional MR actions | gitlab-access, workspace-repositories |
| `comparison` | Owns the read-only comparison contract and concrete sources for change discovery, tree materialization and bounded file reads | workspace-tree, workspace-repositories, workspace-config, gitlab-access |
| `tree-analysis` | Schedules applicable guide hooks per node over a run-local tree facade and finalizes review metadata | workspace-tree, workspace-config |
| `guide-extensions` | Discovers and validates trusted guide modules; publishes the authoring contract listing engine-known hooks | workspace-config, tree-analysis |
| `http-api` | Domain endpoints: consumes the app-selected comparison, analyzes its tree and maps results to the wire contract. Validates reload and issue selection requests | comparison, tree-analysis, workspace-tree, workspace-repositories, workspace-config, api-contract; configuration, server-hub, current-issue, chunk-plans, issue-documents, workspace-summary, workspace-agents, gitlab-mr-review, remote-window (type-only) |
| `api-contract` | Browser-safe wire vocabulary consumed by server and UI; contract changes also require consumer verification | None |
| `ui-assets` | Delivers installed HTML and bundled assets through protected HTTP routes | None |

The workspace tree is the shared base. Sources produce trees; analysis enriches any
tree without knowing its source; `http-api` is the only component combining them.
Authored knowledge (`workspace-config`) stays separate from observed Git state
(`workspace-repositories`, `workspace-summary`, `comparison`). Clients receive structural meaning,
ownership, line totals and review metadata from the server; the UI may derive
display projections from that vocabulary.

`app` constructs components and owns HTTP assembly and process configuration.
An explicit startup role constructs the hosted hub; every server has a separate
selected-hub consumer. App starts both after listening and drains both at shutdown.
App coordinates local configuration reload with hub registrations and source
selection. The configuration owner serializes reloads and issue writes, and
publishes selection and freshness as one accepted observation. The stateless
current-issue interpreter derives context from it. The chooser validates directory
eligibility in the configured developer scope. App bounds that validation and drains
admitted selection writes through completion, including on disconnect or shutdown.
App captures the accepted issue with its freshness once per catalog or document read.
`chunk-plans` and `issue-documents` apply repository participation to that scope.
Each has independent admission, cancellation and shutdown drainage.
Local agent reads share a short-lived cache and an on-demand scan. Each local
submission verifies the recipient on its own uncached connection. Shutdown
cancels the scan and all submissions and drains their sockets. Neither startup, configuration reload,
hub activity nor workspace summary or review reads initiate agent discovery.
Workspace summaries combine cached local Git observations with accepted issue
state read at response time. For independent agent and summary aggregate reads,
`app` supplies both owners with the selected hub's in-memory registrations.
Each queries only the corresponding local endpoint on distinct peer URLs. There is no peer cache, hub
refresh, probe or comparison work. Shutdown drains both local scans and peer reads.
Hosting and consuming remain independent for hub inspection and workspace reads:
consumption uses only an explicitly selected URL, including for self, and HTTP
inspection maps each owner separately so hosting never relays a learned list or
grants authority over registered workspaces. For remote-window navigation relay,
`app` supplies `remote-window` with hosted registrations when available and falls
back to the selected hub's learned registrations so external clients targeting a
hub URL can reach controlled windows connected to any registered loopback peer;
shutdown closes active SSE streams and drains in-flight relays. The
[hub guide](../server/src/components/server-hub/docs/UnitGuide.md) owns observation
and reconciliation semantics.
`lib/json-fetch` owns bounded HTTP JSON reads and posts for hub, summary, agent and
remote-window requests; callers validate their own payloads and translate failures.
`lib/git` owns bounded Git processes and cancellation; `lib/loopback-access` owns
the Host/Origin guard. Domain components receive dependencies from composition.

`guide-extensions` publishes the type-only authoring API at
`@zdreamer/forge/extension`, separately from engine loading operations. Hook execution
owners define their capability contracts; `guide-extensions` composes them, never
the reverse. Loader, runner and configuration internals remain private.

## UI ownership

[UI architecture](../ui/docs/architecture.md) owns frontend component/data
responsibilities, selection and navigator boundaries, and derived presentation
state. This document owns the application-wide authority and lifecycle boundaries.

## Installed browser host

The server serves bundled UI and API from one protected origin. Assets resolve
relative to the installed package, independent of the invocation directory.
Static delivery has no workspace-data responsibility.

## Authority, trust and lifecycle

Authored configuration and repository participation are loaded at startup and
replaced on restart. Missing-at-startup repositories stay excluded; loss of an
available repository fails collection instead of silently reducing the result.

Local configuration is separate from that authored workspace snapshot. `app`
resolves its user and selected-guidance locations once and constructs one
`configuration` owner. Explicit reload accepts each valid concern independently;
rejection retains its prior accepted value, or leaves an initially invalid concern
unavailable. The app injects reload behavior into protected HTTP composition.
Reload neither reselects the workspace/guidance nor restarts listeners or extensions.
The [configuration guide](../server/src/components/configuration/docs/UnitGuide.md)
owns storage and compatible Python/server writes.

Refresh observes the selected comparison within that startup context. Overlapping
requests for the same comparison share in-flight source discovery. The app retains
a bounded set of successful discoveries by typed selection for file reads; analysis
refreshes only its own selection. The source owns finalized membership, sides
and comparison context. Working and ChunkPlan reads acquire live bytes. Local Git
and GitLab MR discoveries pin committed sides. The app publishes and retires
discoveries, including candidates that finish after cancellation. The
[comparison guide](../server/src/components/comparison/docs/UnitGuide.md) owns
the source lifetimes and storage effects.
Each request owns its statistics, analysis and patch. Discovery scope does not
authorize broader dirt capture, checking or staging.

MR review submission runs independently of comparison discovery and link resolution.
`app` always mounts the protected submission route, even without GitLab credentials.
`gitlab-mr-review` binds the live repository origin and reserves the project and MR
for comment publication within this server. Client disconnect cancels that submission;
shutdown stops admission, cancels active submissions and waits for them to settle.
Cancellation does not roll back GitLab writes.

Inspection preserves source and Git index/ref/object contents. Authored YAML is
data; analysis handlers and Git filters are trusted executable code outside that
effects guarantee. File access stays within the selected workspace even when its
Git root extends above it. Precise effects and limits belong to the API contract.

Application composition owns the listener and active operations. Client departure
cancels request-owned cancellable work, while admitted selection writes still drain
through completion. Shutdown stops admission, cancels/reaps owned processes and
releases resources within finite bounds.
