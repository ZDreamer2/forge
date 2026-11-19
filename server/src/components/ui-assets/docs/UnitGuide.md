---
edit-only-context: AI_DOC_PLUGIN/Formats/BaseDoc/BaseDoc.format.md
---

# UI asset delivery

`ui-assets` delivers the built application at `/` and `/assets/`, without
workspace-data or domain dependencies. App composition supplies the asset
directory, resolving installed `dist/ui/` relative to the compiled server module
so delivery is independent of the invocation directory.

App composition also supplies the checkout's live `ui/prototype/` directory for
`/prototype/`, resolving it for both TypeScript and compiled checkout execution.
Unlike built UI assets, the prototype stays in the source tree so design edits need
no rebuild. Responses read files afresh with `Cache-Control: no-store`.
`/prototype` redirects to `/prototype/` when its index exists so relative assets
resolve correctly. Published packages omit the source directory and return 404.

Both surfaces sit behind the global Host/Origin loopback guard and serve only
GET/HEAD requests for existing regular files contained by realpath within their
supplied directory. Route-specific path and file-type allowlists exclude metadata,
encoded paths and arbitrary file serving; prototype assets may use nested
directories. Missing or excluded resources return 404, with no directory listing
or HTML fallback. API behavior belongs to `http-api`; this component has no
selected-workspace file-access responsibility.
