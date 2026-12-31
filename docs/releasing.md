# Release operations

## Release notes

- `0.10.0`: collect line comments across files in Unified, Split or View and
  copy the review or send it to a local Herdr agent. GitLab merge requests
  keep separate drafts and show the simulated merge result when available.
  Submit feedback directly to GitLab, mark an MR as draft or approve the
  reviewed version. Existing workspace, guide and hub settings need no
  migration. GitLab viewing still works with `read_api`; submission requires
  `api` scope and publishing comments requires a non-bot account. See
  [runtime settings](../README.md#run-the-source-server).

- `0.9.0`: switch workspaces from the header even when the sidebar is hidden.
  Forge remembers Unified, Split or View across files and restores that choice
  and the Markdown preview or source preference when you reload or return to
  the same server. Each browser origin keeps its own preferences. Existing
  workspace, guide and hub settings need no migration.

- `0.8.0`: open a dedicated review window with `?window=<id>` and optionally
  hide the sidebar with `?sidebar=hidden`. Desktop clients can discover each
  workspace by `workspaceRoot` in the hub and navigate an open window via
  `POST /api/remote-window/navigate`. The window receives updates through
  `GET /api/remote-window/events`. Existing workspace, guide and hub settings
  need no migration.

- `0.7.0`: click either the workspace name or its issue in the sidebar to
  resume the review. In Issue → Roadmap, expand chunk details in Schema or
  switch to Markdown for the full document. Invalid roadmaps stay readable
  with line diagnostics. The [documents API](../server/docs/protocol/issues.md#roadmap-structure)
  adds `structure` to available roadmaps. Existing workspace, guide and hub
  settings need no migration.

- `0.6.0`: switch workspaces and resume reviews, use Quick Open (Ctrl+K or
  Cmd+K), and read the current issue's roadmap and specification. The sidebar
  shows current issues, Redmine links, outgoing commit counts and read-only
  Herdr agent activity. Unified and Split diffs highlight changes within lines.
  Existing workspace, guide and hub settings need no migration. Update each
  peer for cross-workspace summaries and agent activity. Agent discovery needs
  a running `herdr-core` and a matching Herdr App space; review works without
  them. See [local agent discovery](../README.md#run-the-source-server).
- `0.5.0`: click a diff hunk separator to load and expand omitted unchanged
  lines in one step. The separate “Load omitted context” button is gone. No
  changes to installed workspace, guide or hub settings are required.
- `0.4.1`: read full files in View mode, preview rendered or raw Markdown, and
  see Markdown file sizes and size changes in KiB in the tree. Use Ctrl+` to
  copy the selected path. Paste a GitLab commit URL into Single commit review
  to open a commit already present in a declared local checkout. Existing
  workspace, guide and hub settings are unchanged. GitLab commit links require
  `ZD_AI_FORGE_GITLAB_ORIGIN` but do not require a GitLab token. The bundled
  client and server ship together; API consumers of `characterDelta` must use
  `markdownBytes` instead.
- `0.4.0`: review current-issue ChunkPlans, pinned GitLab merge request diffs and
  local commits or commit ranges from the comparison picker. The header shows
  and can switch the current issue without closing the review. Working Changes
  shows Markdown character deltas and ignores CR at end of line in line diffs.
  Migration: existing workspace, guide and hub settings remain supported. Set
  `BC_AI_AGENT_DEV_NAME` to enable issue switching, and configure
  `ZD_AI_FORGE_GITLAB_ORIGIN` and `GITLAB_TOKEN` to enable GitLab MR review. See the
  [workspace startup settings](../README.md#run-the-source-server) and
  [current-issue settings](../README.md#local-configuration-and-reload).
- `0.3.0`: explicit server hub hosting, selected-hub consumption and protected
  local configuration reload, plus ordered workspace-switcher tiles with a
  complete-list overflow menu and recorded availability. The browser reads its
  own server's hub snapshot on initial load; reload the page to pick up hub
  changes or recovery. Hub failures do not block workspace review. Review updates
  include a unified header, workspace-wide Refresh beside Changes, repository
  tree navigation, importance-aware expansion, optional folder counters,
  authoritative folder guidance, copyable path prefixes and wrapped diffs.
  Migration: existing workspace and guide configuration remains supported; hub
  hosting and selection are opt-in. Configure `serverHubUrl` in the user-level
  `zd-forge/config.yaml`, registrations in `zd-forge/server-hub.yaml`, and start
  the chosen host with `--server-hub`; explicitly reload edited local settings
  on each intended process. No automatic discovery, self-registration or
  installed-server adoption occurs. See [local configuration and reload](../README.md#local-configuration-and-reload).
- `0.2.0`: read-only workspace review UI with canonical tree navigation,
  Type/Importance filters, attributed signals and filtered-source reveal, plus
  syntax-highlighted Pierre unified/split diffs and on-demand context expansion.
  Breaking migration: unified `forge-codebase.yaml` guides with stable IDs and
  ordered parents replace codebase types; fixed guide extension modules replace
  YAML handler lists and the `/analysis` export. Use the `/extension` authoring
  entry. See [migration instructions](../README.md#workspace-configuration-and-migration)
  and [guide extensions](../README.md#guide-extensions). Refresh observes live
  changes; restart reloads configuration and guide modules. No Git mutations,
  agent controls or snapshot guarantees are provided.
- `0.1.2`: published read-only workspace server baseline with bounded file patches.
  The complete React viewer and unified-guide migration are delivered in `0.2.0`.
- `0.1.1`: validates GitHub Actions trusted publishing and provenance. No runtime,
  policy-contract or toolchain changes from bootstrap `0.1.0`.
- `0.1.0`: initial MIT policy-contract/diagnostic prototype.

## Release boundary

This public MIT package keeps compared files and Git state read-only. Explicit
review submissions can send messages to local Herdr agents or publish feedback
and change MR state in GitLab. The issue chooser writes to private workspace
selection state. Review both source history and the packed artifact for private material
before upload.
Package contents are limited to built `dist/`, package metadata, README and
LICENSE; no install hooks run.

`ci.yml` checks pushes to `main`, PRs, manual runs and reusable calls. It installs
the frozen pinned toolchain, runs type/lint/graph/tests and a clean tarball consumer
(which builds explicitly), then packs the checked source. The tarball and
`pack.json` are retained as `npm-package-<commit SHA>` for 14 days.

`publish.yml` runs on pushes to `main`. It reads `package.json` and checks the
public registry: existing versions skip release; an unpublished version invokes
the same CI gate, downloads its own run's artifact, verifies package
name/version/SHA-512, dry-runs and publishes with provenance. Registry/network or
malformed-response errors fail closed. Ordinary commits still run `ci.yml`, but
release nothing unless the manifest version is unpublished. No version is bumped
automatically; merging/pushing a version bump authorizes its release.

Manual dispatch on `main` remains available with an exact version input and
`publish=false` by default; only `publish=true` publishes in manual mode. A manual
run for an existing version verifies/builds the source and validates the artifact,
but skips npm's dry-run because npm rejects even dry-run republishing. An explicit
manual attempt to publish an existing version is rejected by the guard.
Publication attempts are serialized without cancellation. No automatic tags or
GitHub Releases are created.

Actions are SHA-pinned; checkout retains no Git credentials. Verification has
read-only permissions; only the publishing job has `id-token: write`. It installs
no package dependencies and publishes with lifecycle scripts disabled. OIDC uses
GitHub-hosted runners, npm 11.19.0 and no npm secrets. Keep the package repository
URL aligned with `ZDreamer2/forge` for provenance.

## Initial bootstrap (owner authentication)

The package must exist before npm trusted publishing can be configured. After
explicit publication approval and successful CI/dry-run on the release commit:

```sh
RELEASE_DIR="$(mktemp -d)"
gh run download RUN_ID --repo ZDreamer2/forge \
  --name npm-package-COMMIT_SHA --dir "$RELEASE_DIR"
```

Inspect `pack.json` for `@zdreamer/forge`, `0.1.0`, the expected allowlist and
integrity. Publish the unchanged checked tarball using Node 24 and npm 11.19.0:

```sh
npm login --registry=https://registry.npmjs.org/
npm whoami --registry=https://registry.npmjs.org/
npm publish "$RELEASE_DIR"/zdreamer-forge-0.1.0.tgz \
  --ignore-scripts --access public --registry=https://registry.npmjs.org/
```

The owner handles browser authentication and 2FA; never put credentials or OTPs in
source, logs or chat. Confirm the identity is `zdreamer`. Agent publication needs
explicit permission and existing access; the agent cannot handle interactive
account security. Bootstrap has no CI-generated OIDC provenance. Remove local
publishing access with `npm logout` afterward when authorized by the owner.

## Trusted publisher and later releases

Prepare the next unused version (normally `0.1.1`) and a successful dry-run before
configuring the publisher: a new publisher must complete a publication within two
days or be recreated. On npmjs.com, package Settings → Trusted Publisher → GitHub
Actions, set:

| Field | Value |
| --- | --- |
| Organization or user | `ZDreamer2` |
| Repository | `forge` |
| Workflow filename | `publish.yml` |
| Environment | Leave empty |

Use the filename, not `.github/workflows/publish.yml`. No publishing token or
GitHub environment is used. See <https://docs.npmjs.com/trusted-publishers/>.

For each subsequent release:

1. Update the exact package version and release notes; check and review before
   pushing/merging to `main`: that push automatically releases an unpublished
   version after verification. During `0.x`, breaking configuration changes require a
   minor version and migration notes plus installed YAML/registry/routing and
   browser-contract consumer checks. The removed policy export/inspect/type checks
   are not current release gates.
2. Watch the Publish workflow. If checks fail, fix the source and push again with
   the same unpublished version; no additional version bump is needed.
3. Verify registry metadata, tarball integrity, trusted-publishing provenance and
   a fresh registry consumer. Manual dry-runs remain available, but cannot pause
   or replace automatic publication of a version bump on `main`.

Never overwrite/remove a published version. If npm reports an existing version
or returns a temporary 404 after an accepted publication, inspect registry/run
evidence before retrying; do not blindly republish or bump versions.
