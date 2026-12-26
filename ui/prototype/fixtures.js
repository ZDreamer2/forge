// Presentation fixtures only. These do not interpret or read the real workspace.
// Mock server results. The archived #30476 example keeps document order, not catalog order.
window.forgeRoadmaps = (() => {
	const group = (title, children) => ({ kind: "group", title, children });
	const chunk = (number, status, title, links = [], notes = []) => ({
		kind: "chunk",
		number,
		status,
		title,
		links,
		notes,
	});
	// Keep both views of a demo document in sync without parsing Markdown in the browser.
	function valid(children, note) {
		const lines = ["# Chunk Roadmap", ""];
		if (note) lines.push(note, "");
		function append(node, indent) {
			if (node.kind === "group") {
				lines.push(`${indent}- Group: ${node.title}`);
				for (const child of node.children) append(child, `${indent}  `);
				return;
			}
			const status = node.status === "done" ? " (DONE)" : "";
			const references = node.links.length ? ` ${node.links.join(" · ")}` : "";
			lines.push(`${indent}- Chunk ${node.number}${status}: ${node.title}${references}`);
			for (const detail of node.notes) lines.push(`${indent}  - ${detail}`);
		}
		for (const node of children) append(node, "");
		return { status: "valid", children, note, content: lines.join("\n") };
	}
	const plan = (folder) => `[Plan](${folder}/ChunkPlan.md)`;
	const verified = (folder) => [plan(folder), `[Verification](${folder}/CommitMessage.md#verification)`];
	const completed = (number, title, folder) => chunk(number, "done", title, [`— [plan](${folder}/ChunkPlan.md)`]);
	const planned = (number, title, notes) => chunk(number, "planned", title, [], notes);
	return {
		// #30740 has a standalone chunk after the two groups; the library demo has long nested notes.
		workspace: valid([
			group("Workspace experience (no Herdr)", [
				completed(1, "Workspace-first shell and global Workspaces sidebar", "01-WorkspaceShellSidebar"),
				completed(2, "Destination view navigation and Quick Open", "02-DestinationNavQuickOpen"),
				completed(3, "Read-only current-issue documents API", "03-CurrentIssueDocumentsApi"),
				completed(4, "Read-only Issue view for roadmap and spec", "04-ReadOnlyIssueView"),
				completed(
					5,
					"Per-comparison selection restoration and cross-origin workspace resume",
					"05-WorkspaceResumeRestoration",
				),
				completed(6, "Local workspace summary API and outgoing-commit cache", "06-LocalWorkspaceSummaryApi"),
				completed(
					7,
					"Python ForgeServer client and `/forge load` handoff with local fallback",
					"07-ForgeServerLoadHandoff",
				),
				completed(8, "Cross-server workspace summary fan-out", "08-CrossServerWorkspaceSummaries"),
				completed(9, "Workspaces sidebar summary indicators and prototype cleanup", "09-WorkspaceSidebarSummaries"),
			]),
			group("Herdr discovery and cross-workspace agent list", [
				completed(10, "Herdr-core client and local workspace agent discovery", "10-HerdrLocalAgentDiscovery"),
				completed(11, "Cross-workspace agent discovery aggregation", "11-CrossWorkspaceAgentAggregation"),
				completed(12, "Read-only Agents sidebar and workspace activity marks", "12-AgentsSidebarActivity"),
			]),
			planned(13, "Review UI polish for the Herdr App web pane", [
				"Review the existing Forge page in a real Herdr App pane and make small visual fixes scoped to the review experience. Compare before and after in the pane and check the standalone browser for regressions. Use the [IssueSpec](IssueSpec.md#next-review-ui-polish-in-a-herdr-app-pane) for the scope and host boundary.",
				"Agent sessions, messaging and line comments are deferred for later planning.",
			]),
		]),
		library: valid([
			group("Plan the traveling library catalog", [
				planned(1, "Decide how readers find a book at the next library stop", [
					"Follow a reader who remembers the cover of a book but not its title. Compare the clues on the shelf label, in the printed catalog and on the mobile results card. Decide which details must stay visible when the cover image is missing.",
					"Make a sample collection with two editions of the same story, a translation with a different title and an audiobook narrated by the author. List what a reader should see when searching by the original title or the narrator’s name.",
					"Distinguish a copy on the van from one at the depot. A book that can be requested for next week should not appear under **Available today**.",
				]),
				planned(2, "Write the catalog examples and check them with volunteer librarians", [
					"Ask a volunteer to find a large-print edition, choose a pickup stop and explain the expected pickup date. Repeat with a route that visits the same village twice in one week and record where the dates become ambiguous.",
					"Show the same search with no matching books, a matching book on loan and a canceled stop. Write a different next step for each case so readers know whether to edit the search, place a hold or choose another village.",
				]),
			]),
			group("Build the catalog and pickup calendar", [
				planned(3, "Group editions by story", ["Keep the format, language and illustrator on each edition."]),
				planned(4, "Show copies by stop", ["Use the selected route date when counting available copies."]),
				planned(5, "Save a pickup list", ["Keep the reader’s list when they change the pickup stop."]),
			]),
			group("Try the catalog on the road", [
				planned(6, "Rehearse a route change", ["Move a stop to Friday and check existing pickup lists."]),
				planned(7, "Print a route guide", ["Include a sample search and a map of the stops."]),
			]),
		]),
		forge: valid(
			[
				chunk(
					1,
					"done",
					"Review usability — disclosure, sidebar, help, status, favicon and observed-byte Markdown warnings.",
					[plan("01-ReviewUsability"), "[Verification](DesignPrototype.md#chunk-1-build-handoff)"],
				),
				chunk(2, "done", "Source-owned per-file Markdown character deltas and inline markers.", [
					plan("02-MarkdownCharacterDeltas"),
					"[Verification](02-MarkdownCharacterDeltas/BuildReport.md)",
				]),
				chunk(
					3,
					"done",
					"Active server's tracker-neutral current-issue header.",
					["[Delivery record](CommitMessage.md)"],
					["No separate ChunkPlan; Chunk 5 superseded the separate summary refresh."],
				),
				group("ChunkPlan preview and shared comparison review", [
					chunk(4, "done", "Exact-path synthetic CREATE/UPDATE/DELETE previews, with entry-local diagnostics.", [
						plan("04-ChunkPlanComparison"),
						"[Verification](04-ChunkPlanComparison/BuildReport.md#live-local-api-verification)",
					]),
					chunk(5, "done", "Current-issue plan catalog, shared picker, URL/history and one workspace Refresh.", [
						plan("05-ChunkPlanPicker"),
						"[Delivery and verification](05-ChunkPlanPicker/CommitMessage.md)",
					]),
				]),
				chunk(6, "done", "Developer-scoped current-issue chooser and acknowledged save, independent of review.", [
					plan("06-CurrentIssueChooser"),
				]),
				group("GitLab merge-request review", [
					chunk(7, "done", "Bounded, read-only acquisition of exact saved MR revisions.", [
						plan("07-PinnedMrAcquisition"),
						"[Managed checkout and empty-store evidence](07-PinnedMrAcquisition/CommitMessage.md)",
					]),
					chunk(
						10,
						"done",
						"Canonical MR link resolution, pinned analysis/file reads and retained private Git storage.",
						[
							plan("10-GitLabMrComparison"),
							"[Managed checkout verification](10-GitLabMrComparison/CommitMessage.md#verification)",
						],
					),
					chunk(
						8,
						"done",
						"MR picker, URL/history integration and pin-aware Refresh/Retry.",
						verified("08-GitLabMrPicker"),
					),
				]),
				chunk(
					9,
					"done",
					"Working-change diffs ignore CR at EOL, matching pinned MR review.",
					verified("09-IgnoreCrAtEol"),
				),
				group("Local Git commit review", [
					chunk(
						11,
						"done",
						"Read-only local Git source for first-parent commits, roots and two-dot ranges.",
						verified("11-LocalGitComparison"),
					),
					chunk(
						12,
						"done",
						"**Commits** picker with URL/history and pin-aware Refresh/Retry.",
						verified("12-LocalCommitsPicker"),
					),
				]),
			],
			"All chunks are DONE in source. Publication and consuming-workspace adoption are separate.",
		),
		tender: valid([
			group("Tender review", [
				chunk(
					1,
					"done",
					"Build the tender review screen",
					[plan("01-Review"), "[Verification](01-Review/BuildReport.md)"],
					[
						"Show the buyer, deadline and delivery regions together.",
						"Keep the search results visible while reviewing a tender.",
					],
				),
				chunk(2, "done", "Show the search filters that matched each tender", [plan("02-Filters")]),
				chunk(
					3,
					"done",
					"Keep the selected tender when returning from a review",
					[plan("03-Selection")],
					["Restore the selected result on **Back** without resetting the search filters."],
				),
			]),
			group("Explain matches", [
				chunk(4, "done", "Separate the buyer’s region from the delivery location", [plan("04-Regions")]),
				chunk(
					5,
					"planned",
					"Explain why a tender matched",
					[],
					[
						"Show the regions and categories responsible for each match.",
						"Keep the original search terms visible when synonyms match.",
					],
				),
				chunk(6, "planned", "Distinguish an empty result from a search still in progress"),
			]),
			group("Review with users", [
				chunk(
					7,
					"planned",
					"Check result cards with a reviewer",
					[],
					["Compare two tenders with the same buyer but different delivery regions."],
				),
				chunk(8, "planned", "Update the reviewer guide"),
			]),
		]),
		geography: {
			status: "invalid",
			errors: [
				{ line: 6, message: "Chunk 2 is already used on line 5. Give this chunk a unique number." },
				{ line: 8, message: "Add a group name after “Group:”." },
			],
			content: `# Chunk Roadmap

- Group: Geographic search
  - Chunk 1 (DONE): Show the buyer’s region
  - Chunk 2: Filter by delivery location
  - Chunk 2: Mark tenders with multiple delivery regions

- Group:
  - Chunk 4: Check the result list with a reviewer`,
		},
	};
})();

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
