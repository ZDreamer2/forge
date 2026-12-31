---
edit-only-context: AI_DOC_PLUGIN/Formats/BaseDoc/BaseDoc.format.md
---

# @zdreamer/forge

Workspace server and React changes viewer using the shared
`forge-workspace.yaml` registry. Review changes with Type/Importance filters,
signal inspection and syntax-highlighted unified/split diffs.
Review preserves compared files and Git state. The issue chooser saves the
current issue in private workspace state.
Executable: `forge`. Licensed under [MIT](LICENSE).

Read the [codebase overview](docs/overview.md) for repository orientation and routes
to task-specific documentation.

Version `0.4.0` adds review of ChunkPlans, GitLab merge requests and local Git
commits, plus a current-issue chooser. Existing `0.3.0` workspace, guide and hub
configuration remains supported; older installations may need the unified-guide
migration described below. See [local configuration and reload](#local-configuration-and-reload)
for hub and issue-chooser setup. Package publication and workspace adoption are
separate operations.

The `0.x` configuration contract is provisional. Breaking changes require a minor
release with migration notes. Source acceptance, publication and hosting adoption
are separate. See [release operations](https://github.com/ZDreamer2/forge/blob/main/docs/releasing.md).

## Source layout

One package and installation own all dependencies. Its directories separate source
and runtime responsibilities; they are not workspace packages:

```text
server/src/    CLI, HTTP composition, domain components, public API contract and libs
ui/src/        standalone React application, providers and browser data access
docs/          application architecture and installation guidance
tools/         tooling/release and installed-consumer checks
dist/          server TypeScript output and Vite-built ui/ assets
```

See [application architecture](https://github.com/ZDreamer2/forge/blob/main/docs/architecture.md) for boundaries,
[UI architecture](ui/docs/architecture.md) for frontend ownership and state,
and the [HTTP API contract](https://github.com/ZDreamer2/forge/blob/main/server/docs/protocol/overview.md) for wire behavior.
Concrete server and UI build guides live under their respective `docs/forge/`
directories.

## Develop

Use Node 24.21.0 (`.nvmrc`) and Corepack pnpm 11.15.1 from this independent
installation root. Select that Node before running Corepack. Setup is explicit:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm --config.verify-deps-before-run=error exec playwright install chromium
```

Install Chromium's OS dependencies separately where required (`playwright install-deps
chromium`). Checks install neither packages nor browsers.

```sh
corepack pnpm --config.verify-deps-before-run=error run check
```

Root `check` composes installation validation, server and UI source checks, then
fresh packed installed API and Chromium acceptance. It builds and packs once; CI
uses this same gate and retains the checked artifact.

Focused scripts use `corepack pnpm --config.verify-deps-before-run=error run <name>`:

- `check:installation`: tooling types/lint/tests, shared boundaries and clean packed
  installed integration, without component source suites.
- `check:installation:source`: installation validation without building or packing.
- `check:server`: server/contract checks and tests, without a UI build or `dist/`.
- `test:ui`: frontend behavior suites.
- `check:ui`: frontend structure/collection/types/configuration/lint/behavior and frontend-only build.
- `build:ui`: frontend-only Vite emission to `dist/ui/`, including route-tree generation.
- `build`: clean application assembly: server compilation and `build:ui`.
- `test:workspace`: self-contained build, pack and installed API/browser acceptance.

Keep exact pins, the seven-day third-party release-age floor and explicit lifecycle
permissions. `.cache/pnpm` is the portable store default; any host override needs
to match between install and check.

## Run the source server

After building, run from this repository:

```sh
node dist/server/src/main.js serve --workspace /absolute/path/to/checkout
```

The installed CLI form is `forge serve --workspace <path> [--server-hub]`.
Add `--server-hub` once to explicitly host the server hub in this process. It keeps
serving its own workspace and UI. The flag can precede or follow `--workspace <path>`;
user settings cannot turn this role on or off. Relative workspace
paths resolve against the invocation directory; the selected directory is
canonicalized as the authoritative checkout.

Startup reads `docs/forge/workspace/forge-workspace.yaml` inside the selected
checkout. A nonempty process `ZD_AI_FORGE_WORKSPACE_GUIDE` selects another guidance
folder, relative to the checkout or absolute; `.env` cannot override it. Invalid
explicit choices fail without fallback.

Set `ZD_AI_FORGE_PORT` in the process environment or the checkout's `.env`.
A nonempty process value takes precedence; ports are decimal integers from 1024
through 65535, with no default or occupied-port fallback. The checkout's `.env`
allowlist is `ZD_AI_FORGE_PORT`, `BC_AI_AGENT_DEV_NAME`,
`ZD_AI_FORGE_GITLAB_ORIGIN` and `GITLAB_TOKEN`. Values are literal, without
interpolation. Unreadable or invalid-encoding files fail startup.

[Local agent discovery](server/docs/protocol/overview.md#read-local-workspace-agents)
and [message submission](server/docs/protocol/overview.md#send-a-local-agent-message)
connect only to an existing `herdr-core` Unix socket. Both use the process
environment at startup, never the checkout's `.env` or Herdr's `config.toml`.
Set `HC_SOCKET` to the absolute socket path for a custom endpoint. Otherwise
`HC_SESSION` (default `default`) selects `<session>.sock` under
`$XDG_RUNTIME_DIR/herdr-core` or, when unset, `/run/user/<uid>/herdr-core`.
Without a runtime directory the fallback is `$XDG_STATE_HOME/herdr-core/<session>`
(state home defaults to `~/.local/state`). Invalid selected overrides, including
relative paths, disable discovery rather than selecting another core.

To enable GitLab MR review, set `ZD_AI_FORGE_GITLAB_ORIGIN` to the trusted HTTPS
origin and `GITLAB_TOKEN` to a token that can read saved diff versions, merge
requests and repository commits. `read_api` is sufficient for viewing.
[Submitting reviews](server/docs/protocol/changes.md#submit-a-gitlab-merge-request-review)
requires `api` scope; publishing comments also requires a non-bot GitLab identity.
Process values take precedence over `.env`. Restart the server to apply changes.
Missing Git objects
use the declared repository's fetch origin and the service account's normal
noninteractive Git credentials. In the viewer, choose **More → Merge request**
and paste the GitLab merge request link. The analysis and file endpoints
also accept the resolved repository path and IID for direct checks. [GitLab MR API](server/docs/protocol/changes.md#gitlab-merge-requests)

Once ready, the foreground process prints its version, executable/workspace paths
and loopback address. Open that address for the viewer. Refresh observes changes;
restart reloads authored workspace configuration, extensions and repository participation. Stop with
SIGINT or SIGTERM.

GET/HEAD `/` and exact `/assets/` resources are served from the installed package,
independently of the invocation directory. Unknown paths and missing assets return
404 without an HTML fallback. All requests require the printed Host and, when
present, Origin; use `127.0.0.1`, not `localhost`.

Working Changes compares HEAD with working content, including non-ignored untracked files.
Declared repositories participate. Repositories missing at startup stay excluded until restart.
MR review shows what merging would change on the target branch when GitLab
provides a current merge result. Otherwise Forge shows the latest saved diff.
Choose **More → Commits**
to review a single commit or a two-dot range in an available declared repository.
The requested revisions must resolve from local Git objects.
Quick Open (Ctrl+K or Cmd+K) searches views and configured workspaces. Type `mr` or `commits` to open either dialog.
[Local Git mode semantics](server/docs/protocol/changes.md#local-git-commits)

See the
[shared API contract](server/docs/protocol/overview.md#shared-contract) for access and the
[change contract](server/docs/protocol/changes.md) for comparison, ownership and lifecycle
semantics. Inspection preserves source and Git
index/ref/object contents; trusted Git filters and analysis handlers are executable
code outside that effects guarantee.

For a direct check while the server runs, replace the example address with the
address printed by the server:

```sh
FORGE_ADDRESS=http://127.0.0.1:12345
curl "$FORGE_ADDRESS/api/workspace"
curl "$FORGE_ADDRESS/api/changes"
curl "$FORGE_ADDRESS/api/changes/analysis"
```

The viewer provides a workspace-relative changes tree, inclusive folder summaries,
canonical selection and file diffs. Direct links use `/?path=src/example.ts`, with
`/?path=.` for the workspace root; filtered or empty subjects remain directly
selectable in Working Changes. Working patches and complete context observe live content.
MR and Commits patches and complete context carry their resolved historical identity.

See [UI architecture](ui/docs/architecture.md#selected-file-observations) for
selection, refresh and recovery behavior, the
[API file contract](server/docs/protocol/changes.md#read-file-diff) for patches and limits,
and the [viewer design specification](ui/prototype/UiSpec.md) for interaction and
presentation design.

### Live design prototype

For the fictional [design sandbox](ui/prototype/README.md), open `/prototype/` on
the printed address. The checkout's compiled server reads its own `ui/prototype/`
source files with caching disabled: prototype edits need only a browser reload.
The preview is independent of the selected workspace, exposes no workspace files,
and does not establish production behavior or performance. Published packages omit
the prototype and return 404 for this route.

## Local configuration and reload

Local settings live in `$XDG_CONFIG_HOME/zd-forge` when `XDG_CONFIG_HOME` is a
nonempty absolute path, otherwise in `$HOME/.config/zd-forge`. Relative XDG values
are ignored. Reads do not create files. The supported data-only YAML files are:

`config.yaml`:

```yaml
serverHubUrl: http://127.0.0.1:8080/
```

`server-hub.yaml`:

```yaml
servers:
  - id: example
    name: Example workspace
    url: http://127.0.0.1:8080/
```

IDs are unique ASCII slugs; names are literal nonblank display strings. URLs are
absolute HTTP(S) base URLs with optional base paths, without credentials, query or
fragment. Unknown fields, explicit null settings and duplicate YAML keys are
rejected. Missing/empty documents mean no hub URL or an empty registration list.
A list has at most 64 registrations; ID/name/URL limits are 128/256/2048 UTF-8
bytes (URL checked before and after normalization). Editing files does not activate
hosting. On an active host, accepted registration reloads change background probes.
Every server consumes its explicitly selected `serverHubUrl` independently of
hosting. A host with no URL selected learns no list; to consume itself, set its own
base URL in `config.yaml`. Selection does not change the hosted list.

After editing a file, use the server's printed address:

```sh
curl -H 'Content-Type: application/json' -d '{}' "$FORGE_ADDRESS/api/configuration/reload"
```

Each concern independently accepts or rejects the change. Rejection retains an
earlier accepted value; invalid initial configuration is unavailable and logged,
while workspace review remains usable. Repair the file and reload to recover.
The [reload contract](server/docs/protocol/overview.md#reload-local-configuration) defines
result metadata and diagnostics. Reload does not apply authored registry, extension,
guidance-path or port changes; restart for those. Hosting is a startup role;
changing installed services to adopt it is a separate administration step.

On a host, inspect the accepted list and centrally observed availability:

```sh
curl "$FORGE_ADDRESS/api/server-hub/servers"
```

The response is immediate; probes run in the background from the hub, so status
does not prove that a browser can reach a target. Invalid initial registrations
return 503 until repaired and reloaded; rejected later edits retain the accepted
list. The [hub contract](server/docs/protocol/server-hub.md#inspect-hosted-server-hub) defines
freshness, limits and failures.

On any server, inspect its selected source and learned list:

```sh
curl "$FORGE_ADDRESS/api/server-hub/selection"
```

After a selection reload, fetching starts in the background. The response distinguishes
no selection, unavailable configuration, waiting for a first success, successful empty
lists and retained stale data after a refresh failure. Refreshes run automatically;
review remains usable during an outage. The
[selected hub contract](server/docs/protocol/server-hub.md#inspect-selected-server-hub)
defines fields, validation limits and the separate host-observation and consumer-cache
freshness rules. Reload each process that should adopt shared user-file edits.

The collapsible left sidebar lists configured workspaces in registration order.
The header shows the active workspace name and selected issue directory without
tracker links. The directory is workspace-relative when inside the workspace,
otherwise absolute. No selection and unavailable configuration are distinct;
retained context is marked stale after a failed reload or read. Workspace Refresh
reloads local configuration (including hub settings), then rereads issue context
and switcher inspection independently of change-analysis success. It does not wait
for fresh hub probes. `GET /api/issues/current` exposes accepted context; see the
[current-issue contract](server/docs/protocol/issues.md#inspect-current-issue).

Set `BC_AI_AGENT_DEV_NAME` to the literal developer folder name in the selected
checkout's `.env` or the server process environment. A nonempty process value
takes precedence. Restart the server to apply the setting. A missing or invalid
name makes the chooser unavailable while issue inspection and review remain usable.
Activate the issue control to choose an immediate ordinary directory under
`plans/{developer}`, including unnumbered directories. The open comparison, file
and review URL stay in place when you choose an issue. A failed save keeps the
last accepted issue and review visible. Retry the same directory, or use Workspace
Refresh to resolve an uncertain outcome from saved state.

The chooser saves `current_issue.directory` in the selected guidance folder's
`.local/state.json`, including with a relative or external guidance override.
Compatible Python/server writers preserve unrelated fields under the shared
`.local/state.json.lock` directory lock. A crashed writer can leave this lock.
Confirm no writer remains before manually removing that exact lock directory,
then retry. Reload only reads state. The [storage guide](server/src/components/configuration/docs/UnitGuide.md)
owns the format and writer protocol.

## Workspace configuration and migration

The server reads the unified guide registry shared with Python Forge, with required
server repository declarations and optional display name:

```yaml
display_name: Example workspace
repositories:
  - .
  - tools/optional-checkout
parents:
  - shared-conventions
codebases:
  - ../../../shared/conventions/forge-codebase.yaml
  - ../../../app/docs/forge/forge-codebase.yaml
```

Each registered marker is named `forge-codebase.yaml`. In this example, the shared
marker declares `id: shared-conventions` and omits `root`. The app marker declares:

```yaml
id: example-app
root: ../..
parents:
  - shared-conventions
```

`id` is a required nonempty stable guide identifier, unique among available guides.
`root` is optional and relative to the marker directory. A rootless guide supplies
reusable conventions; only available rooted guides own source paths. Ordered
`parents` lists reference distinct registered guide IDs. A rooted guide can also
be reused as a parent without changing its ownership.

Marker references are relative to the containing YAML file; repository paths must
be normalized workspace-relative POSIX paths, with `.` for the main repository.
Repository declarations are ordered and explicit; registering a codebase does not
opt a repository into collection. Closest registered roots determine membership
lexically, including deleted and renamed paths. Python retains its separate
repository scan; registry parity does not imply collection or staging-scope parity.

Missing markers or source roots make registrations unavailable and are optional
until required by ancestry. Present malformed declarations fail even when their
root is missing. Duplicate canonical references, available IDs or roots fail.
Startup validates the workspace chain and independently composes every available
rooted participant with it, including participants without changes. Required
unavailable parents, cycles and contradictory ordering fail before handlers load
or the listener opens. Unrelated rootless ancestry stays unresolved.

`display_name` is an optional nonempty string, preserved literally. If omitted,
the server uses the canonical workspace basename (or root itself). Restart reloads
registration, composition and repository participation; Refresh observes changes
within that startup context.

This is a breaking configuration and public vocabulary migration:

- Replace old type markers with `forge-codebase.yaml`, add stable `id`, register all
  guides in `codebases`, and replace `type` adoption with ordered `parents`.
  Remove `codebase_types`, including empty lists. Legacy declarations fail with
  migration diagnostics rather than compatibility aliases.
- Public analysis-owner facts require `{id, root, guide}`. Changes, analysis and
  file definitions require `{id, root, guidance}`. Definition-map keys and owner
  references remain workspace-relative roots (`.` allowed); stable IDs are values,
  not replacement keys. Ancestry is not exposed as an ownership graph.

Earlier executable-policy installations also need YAML `display_name` and
`repositories`, removal of `workspace.ts` and `@zdreamer/forge/workspace` imports,
and the supported `forge serve --workspace <path>` CLI instead of
`forge inspect-workspace`. Publication and installation repins are separate from
source migration.

## Guide extensions

The [analyzed tree](server/docs/protocol/analysis.md) supplies
classification, raw and attention totals, emphasis and attributed signals. Policies
come from adopted guides. Registering Forge-base and adopting it through workspace
`parents` enables its path classification, planning/test deemphasis and large
changed Markdown warnings. Registration alone does not apply a rootless guide.
Without adopted policies, classification defaults to `code`, emphasis is normal
and signals are empty.

Each workspace or codebase guide can supply the fixed entry
`forge-extension/forge-extension.ts`, with private `internal/` modules and owner-local
`tests/` when needed:

```ts
import type { ForgeExtension } from '@zdreamer/forge/extension';

export default {
  api: 1,
  annotateNode(ctx) {
    if (ctx.node.path === 'tests/critical')
      ctx.node.restoreNormalEmphasis('Review critical tests');
  },
} satisfies ForgeExtension;
```

Use named type-only imports from `@zdreamer/forge/extension`, native erasable
TypeScript ESM and explicit relative import extensions.

Remove YAML `analysis_handlers`, including empty lists, and replace legacy
`@zdreamer/forge/analysis` imports and whole-tree functions with fixed extension
units. Unknown hooks and unsupported `api` revisions fail loading.

Modules load at startup; restart to reload them. Extensions are trusted,
unsandboxed code: await all work and cooperate with cancellation. An applicable
load or hook failure rejects analysis while light APIs remain usable.
See the [analysis guide](https://github.com/ZDreamer2/forge/blob/main/server/src/components/tree-analysis/docs/UnitGuide.md)
for hook scheduling, attribution, source capabilities and execution limits.

## Client integrations

External desktop tools can drive a single dedicated Forge browser window without
rebuilding the Forge UI or opening duplicate tabs:

- **Remote window navigation:** Open Forge with `?window=<id>` (for example
  `/?window=herdr&resume=1`). The page subscribes to
  `GET /api/remote-window/events?window=<id>`, sets a recognizable
  `Forge [<id>]` window title, and follows loopback navigation requests sent
  to `POST /api/remote-window/navigate` (including server-to-server relay across
  registered hub peers). See [Remote window navigation](server/docs/protocol/overview.md#remote-window-navigation).
- **Optional sidebar-free mode:** Add `?sidebar=hidden` (standalone or alongside
  `?window=<id>`) to hide the left workspace/agents column when embedding
  Forge inside another workspace switcher.
- **Hub workspace matching:** `GET /api/server-hub/servers` and
  `/api/server-hub/selection` include each reachable server's canonical
  `workspaceRoot`, allowing a client to map local folders to Forge URLs from one
  hub address.
- **Herdr App:** See
  [herdr-forge-companion](https://github.com/ZDreamer2/herdr-forge-companion)
  for the standalone, layout-agnostic Herdr App mod that launches a dedicated
  `--app` window and optionally auto-follows the active Herdr Space.
