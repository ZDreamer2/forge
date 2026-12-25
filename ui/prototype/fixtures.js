// Presentation fixtures only. These do not interpret or read the real workspace.
// Archived #30476 IssueRoadmap.md, preserved as authored rather than inferred from the plan catalog.
window.forgeRoadmapExample = `# Chunk Roadmap

All chunks are DONE in source. Publication and consuming-workspace adoption are separate.

- Chunk 1 (DONE): Review usability — disclosure, sidebar, help, status, favicon and observed-byte Markdown warnings. [ChunkPlan](01-ReviewUsability/ChunkPlan.md) · [Verification](DesignPrototype.md#chunk-1-build-handoff)
- Chunk 2 (DONE): Source-owned per-file Markdown character deltas and inline markers. [ChunkPlan](02-MarkdownCharacterDeltas/ChunkPlan.md) · [Verification](02-MarkdownCharacterDeltas/BuildReport.md)
- Chunk 3 (DONE): Active server's tracker-neutral current-issue header. [Delivery record](CommitMessage.md) (no separate ChunkPlan; Chunk 5 superseded the separate summary refresh).
- Group: ChunkPlan preview and shared comparison review
  - Chunk 4 (DONE): Exact-path synthetic CREATE/UPDATE/DELETE previews, with entry-local diagnostics. [ChunkPlan](04-ChunkPlanComparison/ChunkPlan.md) · [Verification](04-ChunkPlanComparison/BuildReport.md#live-local-api-verification)
  - Chunk 5 (DONE): Current-issue plan catalog, shared picker, URL/history and one workspace Refresh. [ChunkPlan](05-ChunkPlanPicker/ChunkPlan.md) · [Delivery and verification](05-ChunkPlanPicker/CommitMessage.md)
- Chunk 6 (DONE): Developer-scoped current-issue chooser and acknowledged save, independent of review. [ChunkPlan](06-CurrentIssueChooser/ChunkPlan.md)
- Group: GitLab merge-request review
  - Chunk 7 (DONE): Bounded, read-only acquisition of exact saved MR revisions. [ChunkPlan](07-PinnedMrAcquisition/ChunkPlan.md) · [Managed checkout and empty-store evidence](07-PinnedMrAcquisition/CommitMessage.md)
  - Chunk 10 (DONE): Canonical MR link resolution, pinned analysis/file reads and retained private Git storage. [ChunkPlan](10-GitLabMrComparison/ChunkPlan.md) · [Managed checkout verification](10-GitLabMrComparison/CommitMessage.md#verification)
  - Chunk 8 (DONE): MR picker, URL/history integration and pin-aware Refresh/Retry. [ChunkPlan](08-GitLabMrPicker/ChunkPlan.md) · [Verification](08-GitLabMrPicker/CommitMessage.md#verification)
- Chunk 9 (DONE): Working-change diffs ignore CR at EOL, matching pinned MR review. [ChunkPlan](09-IgnoreCrAtEol/ChunkPlan.md) · [Verification](09-IgnoreCrAtEol/CommitMessage.md#verification)
- Group: Local Git commit review
  - Chunk 11 (DONE): Read-only local Git source for first-parent commits, roots and two-dot ranges. [ChunkPlan](11-LocalGitComparison/ChunkPlan.md) · [Verification](11-LocalGitComparison/CommitMessage.md#verification)
  - Chunk 12 (DONE): **Commits** picker with URL/history and pin-aware Refresh/Retry. [ChunkPlan](12-LocalCommitsPicker/ChunkPlan.md) · [Verification](12-LocalCommitsPicker/CommitMessage.md#verification)
`;

window.forgeGuides = [
	{ id: "forge-base", name: "Forge base", directory: "ai/bc-plugins/dev/forge/codebases/base", parents: [] },
	{ id: "workspace", name: "BiCo workspace", root: ".", directory: "docs/forge/workspace", parents: ["forge-base"] },
	{
		id: "react",
		name: "React frontend",
		directory: "ai/bc-plugins/dev/forge/codebases/ts-react-frontend",
		parents: [],
	},
	{
		id: "typescript",
		name: "TypeScript service",
		directory: "ai/bc-plugins/dev/forge/codebases/ts-service",
		parents: [],
	},
	{ id: "web", root: ".", name: "Web application", directory: "docs/code", parents: [] },
	{
		id: "forge",
		root: "library/tools/forge",
		name: "Forge application",
		directory: "library/tools/forge/docs/forge",
		parents: [],
	},
	{
		id: "forge-server",
		root: "library/tools/forge/server",
		name: "Forge server",
		directory: "library/tools/forge/server/docs/forge",
		parents: ["typescript", "forge"],
	},
	{
		id: "forge-ui",
		root: "library/tools/forge/ui",
		name: "Forge UI",
		directory: "library/tools/forge/ui/docs/forge",
		parents: ["react", "forge"],
	},
];
window.forgeCodebases = window.forgeGuides.filter((guide) => guide.root !== undefined && guide.id !== "workspace");
window.forgeFixtures = [
	{
		repo: "BiCo",
		root: ".",
		codebase: "Web application",
		path: "src/Modules/Tender/Components/TenderList.tsx",
		kind: "M",
		added: 12,
		removed: 4,
		lines: [
			[" ", 'import { TenderCard } from "./TenderCard";'],
			[" ", ""],
			[" ", "export function TenderList({ tenders, isLoading }) {"],
			["-", "  if (!tenders.length) return null;"],
			["+", "  if (isLoading) {"],
			["+", "    return <TenderListSkeleton />;"],
			["+", "  }"],
			[" ", ""],
			["+", "  if (tenders.length === 0) {"],
			["+", '    return <EmptyState title="No tenders found" />;'],
			["+", "  }"],
			[" ", ""],
			[" ", "  return ("],
			["-", '    <div className="tender-list">'],
			["+", '    <section aria-label="Search results" className="tender-list">'],
			[
				"+",
				'      <p className="review-note">Search results include active tenders from every selected region, with matching procurement categories, publication dates, customer details, and submission deadlines available without leaving the review.</p>',
			],
			[
				"+",
				'      <a href="https://example.invalid/tenders/very-long-workspace-reference-without-breaks-0123456789abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz">Open tender reference</a>',
			],
			[" ", "      {tenders.map((tender) => ("],
			[" ", "        <TenderCard key={tender.id} tender={tender} />"],
			[" ", "      ))}"],
			["-", "    </div>"],
			["+", "    </section>"],
			[" ", "  );"],
			[" ", "}"],
		],
	},
	{
		repo: "BiCo",
		root: ".",
		codebase: "Web application",
		path: "src/Modules/Tender/Components/EmptyState.tsx",
		kind: "A",
		added: 18,
		removed: 0,
		lines: [
			["+", "export function EmptyState({ title }) {"],
			["+", "  return ("],
			["+", '    <div className="empty-state">'],
			["+", "      <h2>{title}</h2>"],
			["+", "      <p>Try adjusting your search filters.</p>"],
			["+", "    </div>"],
			["+", "  );"],
			["+", "}"],
		],
	},
	{
		repo: "BiCo",
		root: ".",
		codebase: "Web application",
		path: "src/Modules/Tender/styles/list.css",
		kind: "M",
		added: 9,
		removed: 2,
		lines: [
			[" ", ".tender-list {"],
			["-", "  display: flex;"],
			["+", "  display: grid;"],
			["+", "  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));"],
			[" ", "  gap: 16px;"],
			[" ", "}"],
		],
	},
	{
		repo: "BiCo",
		root: ".",
		codebase: "Documentation",
		path: "docs/tender-search.md",
		from: "docs/search.md",
		kind: "R",
		added: 0,
		removed: 0,
		message: "This file was renamed without content changes.",
		content: [
			"---",
			"owner: tender-search",
			"---",
			"",
			"# Tender search",
			"",
			"Search queries filter active procurement listings by region, category, and submission deadline.",
			"",
			"## Query parameters",
			"",
			"| Parameter | Meaning |",
			"| --- | --- |",
			"| `region` | One or more normalized region codes |",
			"| `category` | Procurement category slug |",
			"| `deadline` | ISO-8601 cutoff date |",
			"",
			"Renamed from `docs/search.md` without content edits. Switch to **View** to read the full document.",
		].join("\n"),
	},
	{
		repo: "BiCo",
		root: ".",
		codebase: "Web application",
		path: "www/img/tender-empty.png",
		kind: "A",
		added: 0,
		removed: 0,
		message: "Binary file · Image preview is outside this prototype.",
	},
	{
		repo: "BiCo",
		root: ".",
		codebase: "Tooling",
		path: "pnpm-lock.yaml",
		kind: "M",
		added: 36,
		removed: 28,
		hidden: true,
		lines: [
			[" ", "lockfileVersion: 9.0"],
			[" ", ""],
			[" ", "importers:"],
			[" ", "  .:"],
			["-", "    version: 1.0.0"],
			["+", "    version: 1.0.1"],
		],
	},
	{
		repo: "Forge",
		root: "library/tools/forge",
		codebase: "Forge UI",
		path: "library/tools/forge/ui/src/Components/WorkspaceHeader.tsx",
		kind: "M",
		added: 7,
		removed: 3,
		lines: [
			[" ", "export function WorkspaceHeader({ workspace, refresh }) {"],
			[" ", "  return ("],
			[" ", "    <header>"],
			[" ", "      <h1>{workspace.name}</h1>"],
			["-", "      <button onClick={refresh}>Reload</button>"],
			["+", "      <button onClick={refresh}>Refresh</button>"],
			[" ", "    </header>"],
			[" ", "  );"],
			[" ", "}"],
		],
	},
	{
		repo: "Forge",
		root: "library/tools/forge",
		codebase: "Forge UI",
		path: "library/tools/forge/ui/src/Components/LegacySummary.tsx",
		kind: "D",
		added: 0,
		removed: 14,
		lines: [
			["-", "export function LegacySummary({ count }) {"],
			["-", "  return <p>{count} changes</p>;"],
			["-", "}"],
		],
	},
];

// Explicit, fictional analysis metadata. The production server owns classification.
const fixtureMetadata = [
	["code", "medium"],
	["code", "medium"],
	["code", "low"],
	["doc", "medium"],
	["assets", "medium"],
	["config", "none"],
	["code", "medium"],
	["code", "medium"],
];
window.forgeFixtures.forEach((file, index) => {
	[file.type, file.importance] = fixtureMetadata[index];
});
window.forgeFixtures.push(
	{
		repo: "BiCo",
		root: ".",
		codebase: "Web application",
		path: "src/Modules/Tender/tests/TenderList.test.tsx",
		type: "tests",
		importance: "low",
		kind: "A",
		added: 24,
		removed: 0,
		lines: [
			["+", 'it("shows an empty state when no tenders match", () => {'],
			["+", "  render(<TenderList tenders={[]} isLoading={false} />);"],
			["+", '  expect(screen.getByText("No tenders found")).toBeVisible();'],
			["+", "});"],
		],
	},
	{
		repo: "BiCo",
		root: ".",
		codebase: "Planning",
		path: "plans/forge-viewer/DesignNotes.md",
		type: "doc",
		importance: "none",
		kind: "A",
		added: 32,
		removed: 0,
		lines: [
			["+", "# Viewer design notes"],
			["+", ""],
			["+", "Explore independent type and importance filters."],
		],
		content: [
			"# Viewer design notes",
			"",
			"Explore independent type and importance filters without adding permanent workspace totals to the header.",
			"",
			"## Checklist",
			"",
			"- [x] Keep `Unified`, `Split`, and `View` in a single compact header control",
			"- [x] Default Markdown `View` to **Rendered**, with a quick switch to **Markdown** source",
			"- [ ] Confirm KiB size formatting on added, deleted, and unchanged `.md` files",
			"",
			"> [!NOTE]",
			"> These notes live under `plans/` and start hidden until the **None** importance filter is enabled.",
		].join("\n"),
	},
	{
		repo: "Forge",
		root: "library/tools/forge",
		codebase: "Forge UI",
		path: "library/tools/forge/ui/src/Legacy/OldHeader.tsx",
		type: "code",
		importance: "medium",
		kind: "D",
		added: 0,
		removed: 16,
		lines: [["-", "export const OldHeader = () => <h1>Forge</h1>;"]],
	},
);

// Illustrative server-owned analysis signals. They are independent of importance.
window.forgeFixtures[0].signals = [
	{
		severity: "warning",
		message: "The loading and empty-state branches changed together. Check that loading never flashes an empty result.",
		handler: "workspace:review-ui",
	},
];
window.forgeFixtures.find((file) => file.path.endsWith("WorkspaceHeader.tsx")).signals = [
	{
		severity: "notice",
		message: "Refresh wording changed; verify the matching recovery action uses the same term.",
		handler: "codebase:forge-ui",
		location: { side: "current", line: 23, column: 7 },
	},
];
window.forgeFixtures.find((file) => file.path.startsWith("plans/")).signals = [
	{
		severity: "warning",
		message: "These design notes still reference a retired content endpoint.",
		handler: "workspace:documentation-links",
		location: { side: "current", line: 20 },
	},
];
const markdownWarningPrefix = "Markdown file exceeds 20 KiB, currently ";
const markdownWarningSize = "24.1 KiB";
window.forgeFixtures.push(
	{
		repo: "BiCo",
		root: ".",
		codebase: "Documentation",
		path: "docs/architecture/WorkspaceReviewGuide.md",
		type: "doc",
		importance: "medium",
		kind: "M",
		added: 16,
		removed: 5,
		signals: [
			{
				severity: "warning",
				message: `${markdownWarningPrefix}${markdownWarningSize}. Consider splitting it into focused documents.`,
				messageEmphasis: {
					start: markdownWarningPrefix.length,
					end: markdownWarningPrefix.length + markdownWarningSize.length,
				},
				handler: "builtin:large-markdown",
			},
		],
		lines: [
			[" ", "# Workspace review guide"],
			[" ", ""],
			["-", "Review each repository separately."],
			["+", "Review coordinated workspace changes together."],
		],
		content: [
			"---",
			"edit-only-context: AI_DOC_PLUGIN/Formats/BaseDoc/BaseDoc.format.md",
			"scope: workspace-review",
			"---",
			"",
			"# Workspace review guide",
			"",
			"Review coordinated workspace changes together across the main repository and declared nested repositories.",
			"",
			"> [!WARNING]",
			"> This guide exceeds 20 KiB. Keep reference contracts split into focused documents so reviewers and agents can load only what they need.",
			"",
			"## Review modes",
			"",
			"| Mode | Purpose |",
			"| --- | --- |",
			"| **Unified** | Compact single-column diff with inline context |",
			"| **Split** | Side-by-side baseline and current comparison |",
			"| **View** | Full-file reading (Rendered or Markdown source for `.md` files) |",
			"",
			"## Keyboard shortcuts",
			"",
			"- Press ``Shift + ` `` to copy the selected file or folder path.",
			"- Use `Ctrl + Click` on a tree row to select and copy its path.",
			"- See [Tender search](../tender-search.md) for search filter conventions.",
			"",
			"```ts",
			"export function formatMarkdownSize(base: number | null, current: number | null): string {",
			"  if (base == null && current != null) return (current / 1024).toFixed(1);",
			"  if (base != null && current == null) return (base / 1024).toFixed(1);",
			"  // Modified files show baseline KiB plus signed delta",
			'  return [(base! / 1024).toFixed(1), "+", ((current! - base!) / 1024).toFixed(1)].join("");',
			"}",
			"```",
		].join("\n"),
	},
	{
		repo: "BiCo",
		root: ".",
		codebase: "Documentation",
		path: "docs/review-checklist.md",
		type: "doc",
		importance: "medium",
		kind: "M",
		added: 3,
		removed: 19,
		lines: [
			[" ", "# Review checklist"],
			[" ", ""],
			["-", "Legacy manual verification steps removed after automation."],
			["+", "Focus on changed contracts, signals, and high-importance code paths."],
		],
		content: [
			"# Review checklist",
			"",
			"Focus on changed contracts, signals, and high-importance code paths.",
			"",
			"1. Scan **High** importance files first.",
			"2. Inspect amber warnings and blue-gray notices.",
			"3. Switch to **View** when reading whole documentation files.",
		].join("\n"),
	},
	{
		repo: "BiCo",
		root: ".",
		codebase: "Documentation",
		path: "docs/legacy-workflow.md",
		type: "doc",
		importance: "low",
		kind: "D",
		added: 0,
		removed: 28,
		lines: [
			["-", "# Legacy review workflow"],
			["-", ""],
			["-", "Inspect each repository in a separate terminal window."],
		],
		content: [
			"# Legacy review workflow",
			"",
			"Inspect each repository in a separate terminal window and compare patches manually.",
			"",
			"> [!NOTE]",
			"> Retired in favor of the unified workspace review tree.",
		].join("\n"),
	},
);
window.forgeFolderSignals = [
	{
		repo: "Forge",
		path: "library/tools/forge",
		signals: [
			{
				severity: "notice",
				message: "This repository includes UI and tooling changes. Review their integration together.",
				handler: "workspace:cross-cutting-review",
			},
		],
	},
];

// Authored importance outcomes, not a browser-side policy implementation.
// Suffix examples are global; Core/Domain/vendor path examples belong to BiCo only.
window.forgeFixtures.push(
	{
		repo: "BiCo",
		root: ".",
		codebase: "Web application",
		path: "src/Core/Review/ReviewPolicy.php",
		type: "code",
		importance: "high",
		kind: "M",
		added: 6,
		removed: 2,
		lines: [
			[" ", "<?php"],
			["-", "return $changes;"],
			["+", "return $policy->review($changes);"],
		],
	},
	{
		repo: "BiCo",
		root: ".",
		codebase: "Web application",
		path: "src/Domain/Review/ReviewScope.php",
		type: "code",
		importance: "high",
		kind: "M",
		added: 4,
		removed: 1,
		lines: [
			[" ", "<?php"],
			["-", "return $repository;"],
			["+", "return $workspace->reviewScope();"],
		],
	},
	{
		repo: "BiCo",
		root: ".",
		codebase: "Web application",
		path: "src/Modules/Tender/Domain/Tender.php",
		type: "code",
		importance: "high",
		kind: "M",
		added: 5,
		removed: 2,
		lines: [
			[" ", "<?php"],
			["-", "return $this->deadline;"],
			["+", "return $this->submissionDeadline();"],
		],
	},
	{
		repo: "BiCo",
		root: ".",
		codebase: "Web application",
		path: "src/Core/Review/panel.css",
		type: "code",
		importance: "low",
		kind: "M",
		added: 3,
		removed: 1,
		lines: [
			[" ", ".review-panel {"],
			["-", "  gap: 12px;"],
			["+", "  gap: 8px;"],
			[" ", "}"],
		],
	},
	{
		repo: "BiCo",
		root: ".",
		codebase: "Web application",
		path: "src/Core/Review/panel.phtml",
		type: "code",
		importance: "low",
		kind: "M",
		added: 2,
		removed: 1,
		lines: [
			["-", "<h2>Changes</h2>"],
			["+", "<h2>Matching changes</h2>"],
		],
	},
	{
		repo: "BiCo",
		root: ".",
		codebase: "Web application",
		path: "src/Modules/Tender/Domain/Templates/panel.blade.php",
		type: "code",
		importance: "low",
		kind: "M",
		added: 2,
		removed: 1,
		lines: [
			["-", "<h2>{{ $tender->name }}</h2>"],
			["+", "<h2>{{ $tender->displayName() }}</h2>"],
		],
	},
	{
		repo: "BiCo",
		root: ".",
		codebase: "Web application",
		path: "library/vendor/example/Normalizer.php",
		type: "code",
		importance: "low",
		kind: "M",
		added: 2,
		removed: 1,
		lines: [
			[" ", "<?php"],
			["-", "return trim($value);"],
			["+", "return trim((string) $value);"],
		],
	},
	{
		repo: "Forge",
		root: "library/tools/forge",
		codebase: "Forge UI",
		path: "library/tools/forge/ui/src/review.css",
		type: "code",
		importance: "low",
		kind: "M",
		added: 2,
		removed: 1,
		lines: [
			[" ", ".review {"],
			["-", "  gap: 12px;"],
			["+", "  gap: 8px;"],
			[" ", "}"],
		],
	},
	{
		repo: "Forge",
		root: "library/tools/forge",
		codebase: "Forge server",
		path: "library/tools/forge/server/src/Core/ReviewPolicy.ts",
		type: "code",
		importance: "medium",
		kind: "M",
		added: 3,
		removed: 1,
		lines: [
			["-", "return changes;"],
			["+", "return review(changes);"],
		],
	},
	{
		repo: "Forge",
		root: "library/tools/forge",
		codebase: "Forge tooling",
		path: "library/tools/forge/library/vendor/example/Normalizer.ts",
		type: "code",
		importance: "medium",
		kind: "M",
		added: 2,
		removed: 1,
		lines: [
			["-", "return value.trim();"],
			["+", "return String(value).trim();"],
		],
	},
);

// Authored Markdown byte sizes (baseline and current), independent of excerpt/line counts.
const markdownSizes = {
	"docs/tender-search.md": { base: 6554, current: 6554 },
	"plans/forge-viewer/DesignNotes.md": { base: null, current: 3277 },
	"docs/architecture/WorkspaceReviewGuide.md": { base: 23962, current: 24678 },
	"docs/review-checklist.md": { base: 12902, current: 11059 },
	"docs/legacy-workflow.md": { base: 8704, current: null },
};
window.forgeFixtures.forEach((file) => {
	if (/\.md$/i.test(file.path)) file.markdownBytes = markdownSizes[file.path] ?? null;
});

// A bounded 100-file design example, not a suggested review batch size.
window.forgeLargeFixtures = [...window.forgeFixtures];
const exampleModules = ["Tender", "Search", "Notifications", "Accounts", "Reports", "Subscriptions"];
for (let index = 0; window.forgeLargeFixtures.length < 100; index++) {
	const forge = index % 3 === 0;
	const moduleName = exampleModules[index % exampleModules.length];
	const type = ["code", "code", "tests", "doc", "config", "assets"][index % 6];
	const importance = type === "tests" ? "low" : "medium";
	const kind = ["M", "M", "A", "D", "R"][index % 5];
	const extension = { code: "tsx", tests: "test.tsx", doc: "md", config: "yaml", assets: "png" }[type];
	const filename = `${index % 7 === 0 ? "WorkspaceChangeNotificationPreferences" : `${moduleName}View`}${String(index + 1).padStart(2, "0")}.${extension}`;
	const folder = forge
		? `library/tools/forge/ui/src/Components/Review/${moduleName}/Details`
		: `src/Modules/${moduleName}/Components/Management/Preferences/Details`;
	const markdownBytes =
		type !== "doc"
			? undefined
			: index === 9
				? null
				: kind === "D"
					? { base: (4 + (index % 9)) * 1024 + 307, current: null }
					: kind === "A"
						? { base: null, current: (2 + (index % 7)) * 1024 + 205 }
						: index % 12 === 3
							? { base: 3277, current: 3301 }
							: { base: (10 + (index % 15)) * 1024 + 410, current: (10 + (index % 15)) * 1024 - 819 };
	window.forgeLargeFixtures.push({
		repo: forge ? "Forge" : "BiCo",
		root: forge ? "library/tools/forge" : ".",
		codebase: forge ? "Forge UI" : "Web application",
		path: `${folder}/${filename}`,
		type,
		importance,
		kind,
		...(kind === "R" ? { from: `${folder}/Previous${filename}` } : {}),
		added: kind === "D" || type === "assets" ? 0 : 4 + (index % 27),
		removed: kind === "A" || type === "assets" ? 0 : 1 + (index % 13),
		...(type === "doc" ? { markdownBytes } : {}),
		...(type === "assets"
			? { message: "Binary image file." }
			: {
					lines:
						kind === "D"
							? [["-", "// Previous example content"]]
							: kind === "A"
								? [["+", "// New example content"]]
								: [
										["-", "// Previous example content"],
										["+", "// Updated example content"],
									],
				}),
	});
}
