import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Browser, chromium, type Locator, type Page, type Request } from "playwright";
import type {
	AnalysisWireNode,
	CrossWorkspaceAgents,
	ServerHubSelection,
	WorkspaceAgents,
	WorkspaceAnalysis,
	WorkspaceSummaries,
	WorkspaceSummary,
} from "../../server/src/components/api-contract/index.ts";
import { holdReviewDelivery, verifyInstalledDiffs, workingGeometry } from "./workspace-consumer-ui-diffs.ts";

type Deps = {
	address: string;
	workspace: string;
	workspaceName: string;
	sourceState: (workspace: string) => { files: Record<string, string>; repositories: unknown };
	run(command: string, args: string[], cwd: string): string;
};

function row(page: Page, path: string) {
	return page
		.locator("[data-path]")
		.filter({ has: page.locator(`button[aria-pressed][aria-label=${JSON.stringify(`Select ${path}`)}]`) });
}

function select(page: Page, path: string) {
	return page.getByRole("button", { name: `Select ${path}`, exact: true });
}

function inspect(page: Page, path: string, severity: "warnings" | "notices") {
	return row(page, path).getByRole("button", { name: `Inspect ${severity} for ${path}`, exact: true });
}

function signalDetails(page: Page) {
	return page.getByRole("region", { name: "Signal details", exact: true });
}

async function summary(page: Page, label: string, files: number, removed: number, added: number) {
	await page
		.getByLabel(`${label}: ${files} changed files, ${removed} removed lines, ${added} added lines`, { exact: true })
		.waitFor();
}

function totals(nodes: AnalysisWireNode[]) {
	return nodes.reduce(
		(sum, node) => ({
			files: sum.files + 1,
			removed: sum.removed + (node.statistics?.binary ? 0 : (node.statistics?.removed ?? 0)),
			added: sum.added + (node.statistics?.binary ? 0 : (node.statistics?.added ?? 0)),
		}),
		{ files: 0, removed: 0, added: 0 },
	);
}

async function waitSelected(page: Page, path?: string) {
	await page.waitForURL((url) => url.searchParams.get("path") === (path ?? null));
	const viewer = page.getByRole("region", { name: "Selection details", exact: true });
	await viewer.getByRole("heading", { name: path ?? "Workspace changes", exact: true }).waitFor();
}

async function settled(page: Page) {
	await page.getByRole("button", { name: "Refresh workspace", exact: true }).and(page.locator(":enabled")).waitFor();
}

async function refreshAnalysis(page: Page): Promise<WorkspaceAnalysis> {
	await settled(page);
	// Arm both reads before the click: an unchanged summary or collapsed row
	// cannot acknowledge a new Refresh. Callers still assert the resulting UI.
	const workspace = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/workspace");
	const analysis = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/changes/analysis");
	await page.getByRole("button", { name: "Refresh workspace", exact: true }).click();
	const [workspaceResponse, analysisResponse] = await Promise.all([workspace, analysis]);
	assert.equal(workspaceResponse.status(), 200);
	assert.equal(analysisResponse.status(), 200);
	await workspaceResponse.finished();
	const facts = (await analysisResponse.json()) as WorkspaceAnalysis;
	await settled(page);
	return facts;
}

async function expectPortal(page: Page, trigger: Locator, inspectTooltip?: (tooltip: Locator) => Promise<void>) {
	await trigger.hover();
	await trigger.and(page.locator("[aria-describedby]")).waitFor();
	const tooltipId = await trigger.getAttribute("aria-describedby");
	const tooltip = page.locator(`[role="tooltip"][id=${JSON.stringify(tooltipId)}]`);
	await tooltip.waitFor();
	const deadline = Date.now() + 30_000;
	while (
		(await tooltip.evaluate((element) => element.ownerDocument.defaultView.getComputedStyle(element).opacity)) !== "1"
	) {
		assert.ok(Date.now() < deadline, "Tooltip must reach its final opacity");
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	assert.equal(
		await tooltip.evaluate((element) => !element.closest("[data-workspace-shell]")),
		true,
		"Production tooltips must use their portal",
	);
	assert.equal(
		await tooltip.evaluate((element) => element.ownerDocument.defaultView.getComputedStyle(element).backgroundColor),
		"rgb(255, 255, 255)",
	);
	await inspectTooltip?.(tooltip);
	await page.mouse.move(1090, 1);
	await tooltip.waitFor({ state: "hidden" });
	// Mantine opens focus tooltips for keyboard-visible focus.
	await page.keyboard.press("Tab");
	await trigger.focus();
	await tooltip.waitFor();
	await trigger.blur();
	await tooltip.waitFor({ state: "hidden" });
}

async function expectNoTooltip(page: Page, target: Locator, focusable = false) {
	await target.hover();
	// Cross Mantine's hover delay and transition before observing absence.
	await page.waitForTimeout(400);
	assert.equal(await page.getByRole("tooltip").count(), 0, "This control has no hover tooltip");
	assert.equal(await target.getAttribute("aria-describedby"), null);
	if (focusable) {
		await page.keyboard.press("Tab");
		await target.focus();
		await page.waitForTimeout(400);
		assert.equal(await page.getByRole("tooltip").count(), 0, "This control has no focus tooltip");
		await target.blur();
	} else {
		assert.equal(await target.evaluate((element) => element.matches("button, [tabindex]")), false);
	}
	await page.mouse.move(1090, 1);
}

async function dragDivider(page: Page, divider: Locator, width: number) {
	const bounds = await divider.boundingBox();
	assert.ok(bounds);
	const y = bounds.y + bounds.height / 2;
	const x = bounds.x + bounds.width / 2;
	const current = Number(await divider.getAttribute("aria-valuenow"));
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x + width - current, y);
	await page.mouse.up();
}

function workspaceViews(page: Page) {
	return page.getByRole("navigation", { name: "Workspace views", exact: true });
}

async function tabToMore(page: Page) {
	await workspaceViews(page).getByRole("button", { name: "Changes", exact: true }).press("Tab");
	await workspaceViews(page).getByRole("button", { name: "More comparisons" }).and(page.locator(":focus")).waitFor();
}

async function chooseComparison(page: Page, destination: "Merge request" | "Commits" | "All ChunkPlans") {
	await tabToMore(page);
	await page.keyboard.press("Enter");
	const popover = page.getByRole("dialog", { name: "More comparisons", exact: true });
	for (const name of ["Merge request", "Commits", "All ChunkPlans"]) {
		await popover.getByRole("button", { name, exact: true }).and(page.locator(":focus")).waitFor();
		if (name === destination) break;
		await page.keyboard.press("Tab");
	}
	await page.keyboard.press("Enter");
	return popover;
}

async function verifyIssueChoiceDuringReview(
	page: Page,
	paths: { issue: string; nextIssue: string; foreignIssue: string; nextPlan: string; screenshots: string },
) {
	const { issue, nextIssue, foreignIssue, nextPlan, screenshots } = paths;
	const trigger = (path: string) => page.getByRole("button", { name: `Switch current issue: ${path}`, exact: true });
	const dialog = page.getByRole("dialog", { name: "Switch current issue", exact: true });
	const currentTrigger = trigger(issue);
	const nextTrigger = trigger(nextIssue);
	const currentChoice = dialog.getByRole("button", { name: issue, exact: true });
	const nextChoice = dialog.getByRole("button", { name: nextIssue, exact: true });
	const viewer = page.getByRole("region", { name: "Selection details", exact: true });
	const visiblePatch = viewer.locator("diffs-container [data-line]").filter({ hasText: "Preview café" }).first();

	const exactReviewUrl = page.url();
	const reviewRequests: string[] = [];
	let choiceReads = 0;
	const recordRequest = (request: Request) => {
		const path = new URL(request.url()).pathname;
		if (path === "/api/issues/choices") choiceReads++;
		if (path === "/api/changes/analysis" || path === "/api/changes/file") reviewRequests.push(request.url());
	};
	page.on("request", recordRequest);
	try {
		await currentTrigger.hover();
		await currentTrigger.focus();
		// Allow a delayed hover handler to run before checking for unintended reads.
		await page.waitForTimeout(400);
		assert.equal(await dialog.count(), 0, "Hover and focus leave the issue chooser closed");
		assert.equal(choiceReads, 0);
		await currentTrigger.click();
		await currentChoice.waitFor();
		assert.equal(await currentChoice.getAttribute("aria-current"), "true");
		await nextChoice.waitFor();
		assert.equal(await dialog.getByText("plans/Browser/", { exact: true }).isVisible(), true);
		assert.equal(await dialog.getByText(foreignIssue, { exact: true }).count(), 0);
		await page.keyboard.press("Escape");
		await dialog.waitFor({ state: "hidden" });
		await currentTrigger.and(page.locator(":focus")).waitFor();
		assert.equal(page.url(), exactReviewUrl);

		await page.keyboard.press("Enter");
		await nextChoice.waitFor();
		assert.equal(choiceReads, 2, "Each activation reads the current choices");
		await nextChoice.click();
		await dialog.waitFor({ state: "hidden" });
		await nextTrigger.and(page.locator(":focus")).waitFor();
		const plans = await chooseComparison(page, "All ChunkPlans");
		await plans.getByRole("button", { name: `Chunk 11: New scope · ${nextPlan}`, exact: true }).waitFor();
		const oldPlans = plans.getByRole("button").filter({ hasText: `${issue}/` });
		assert.equal(await oldPlans.count(), 0);
		await page.keyboard.press("Escape");
		await workspaceViews(page)
			.getByTitle(new URL(exactReviewUrl).searchParams.get("planPath") ?? "", { exact: true })
			.waitFor();
		assert.equal(page.url(), exactReviewUrl, "Choosing an issue preserves the exact comparison and file URL");
		await visiblePatch.waitFor();
		assert.deepEqual(reviewRequests, [], "Choosing an issue sends no analysis or file-patch request");
	} finally {
		page.off("request", recordRequest);
	}

	await page.reload();
	await nextTrigger.waitFor();
	await visiblePatch.waitFor();
	assert.equal(page.url(), exactReviewUrl, "Page reload preserves the comparison and file after the issue write");
	await page.setViewportSize({ width: 600, height: 800 });
	const path = nextTrigger.getByText(nextIssue, { exact: true });
	assert.equal(await path.getAttribute("title"), nextIssue);
	assert.ok(await path.evaluate((element) => element.scrollWidth > element.clientWidth));
	await page.screenshot({ path: join(screenshots, "current-issue-chooser-narrow.png") });
}

async function verifyInstalledIssueView(
	page: Page,
	{ address, workspace, sourceState }: Deps,
	issue: string,
	screenshots: string,
) {
	const spec = join(workspace, issue, "IssueSpec.md");
	const content = `![Diagram](issue-diagram.png)\n\n[Review plan](11-New%20scope/ChunkPlan.md)\n\n${"- Requirement\n".repeat(80)}`;
	writeFileSync(spec, `# Initial specification\n\n${content}`);
	const roadmap = join(workspace, issue, "IssueRoadmap.md");
	const work = "  - Planned work\n".repeat(80);
	writeFileSync(
		roadmap,
		"# Browser roadmap\n\n![Diagram](issue-diagram.png)\n\n" +
			"- Group: Delivery\n  - Chunk 1 (DONE): Prepare release\n    - Verify installed package\n" +
			`- Chunk 2: Publish release\n${work}  - [Read specification](IssueSpec.md)\n`,
	);
	const before = sourceState(workspace);
	const unexpected: string[] = [];
	const recordRequest = (request: Request) => {
		const path = new URL(request.url()).pathname;
		if (path.startsWith("/api/changes/") || path.endsWith("/issue-diagram.png")) unexpected.push(request.url());
	};
	const pane = page.getByRole("main");
	const specUrl = `${address}/?view=issue&document=spec`;
	const updated = pane.getByRole("heading", { name: "Revised specification" });
	const schema = pane.getByRole("button", { name: "Schema", exact: true });
	const markdown = pane.getByRole("button", { name: "Markdown", exact: true });
	const assertFits = async () => {
		assert.ok(
			await pane.evaluate(
				(element) =>
					element.scrollWidth <= element.clientWidth &&
					element.ownerDocument.documentElement.scrollWidth <= element.ownerDocument.defaultView.innerWidth,
			),
		);
	};
	page.on("request", recordRequest);
	try {
		await page.goto(`${address}/?view=issue`);
		await schema.waitFor();
		assert.equal(await schema.getAttribute("aria-pressed"), "true");
		await pane.getByRole("heading", { name: "Delivery" }).waitFor();
		const chunk = pane.getByRole("button", { name: /Prepare release/ });
		await chunk.getByLabel("Done", { exact: true }).waitFor();
		await pane.getByLabel("Planned", { exact: true }).waitFor();
		const detail = pane.getByText("Verify installed package", { exact: true });
		assert.equal(await detail.count(), 0);
		await chunk.click();
		await detail.waitFor();
		// The chooser scenario leaves the viewport narrow and the long issue selected.
		const bar = await workspaceViews(page).boundingBox();
		const main = await pane.boundingBox();
		assert.ok(bar && main);
		assert.equal(main.y, bar.y + bar.height);
		assert.equal(main.x, bar.x);
		assert.equal(main.width, bar.width);
		assert.equal(main.y + main.height, page.viewportSize()?.height);
		await assertFits();
		await page.screenshot({ path: join(screenshots, "issue-view-narrow.png") });
		await markdown.click();
		assert.equal(await markdown.getAttribute("aria-pressed"), "true");
		await pane.getByRole("heading", { name: "Browser roadmap" }).waitFor();
		await pane.getByText("Diagram", { exact: true }).waitFor();
		assert.equal(await pane.locator("img").count(), 0);
		await schema.click();
		await chunk.and(page.locator('[aria-expanded="true"]')).waitFor();
		await detail.waitFor();
		await markdown.click();
		await pane.evaluate((element) => {
			element.scrollTop = 100;
		});
		assert.equal(await pane.evaluate((element) => element.scrollTop), 100);
		await pane.getByRole("link", { name: "Read specification" }).click();
		await page.waitForURL(specUrl);
		const initial = pane.getByRole("heading", { name: "Initial specification" });
		await initial.waitFor();
		assert.equal(await pane.evaluate((element) => element.scrollTop), 0);
		await page.reload();
		await initial.waitFor();
		assert.equal(page.url(), specUrl);
		assert.deepEqual(sourceState(workspace), before);
		await pane.evaluate((element) => {
			element.scrollTop = 150;
		});
		writeFileSync(spec, `# Revised specification\n\n${content}`);
		await page.getByRole("button", { name: "Refresh workspace", exact: true }).click();
		await updated.waitFor();
		assert.equal(await pane.evaluate((element) => element.scrollTop), 150);
		assert.deepEqual(unexpected, [], "Issue navigation and Refresh read no comparison or embedded image");
	} finally {
		page.off("request", recordRequest);
	}
	await pane.getByRole("link", { name: "Review plan" }).click();
	await page.waitForURL((url) => url.searchParams.get("planPath") === `${issue}/11-New scope/ChunkPlan.md`);
	await page
		.getByRole("region", { name: "Selection details" })
		.getByText(/Synthetic preview/)
		.first()
		.waitFor();
	await page.goBack();
	await updated.waitFor();
	assert.equal(page.url(), specUrl);

	page.on("request", recordRequest);
	try {
		await pane.getByRole("button", { name: "IssueRoadmap.md", exact: true }).click();
		await schema.waitFor();
		writeFileSync(
			roadmap,
			`![Diagram](issue-diagram.png)\n\n- Chunk 1: Prepare release\n${work}` +
				"- Chunk 1: Duplicate release\n\n```ts\nconst phase = 1;\n```\n",
		);
		await page.getByRole("button", { name: "Refresh workspace", exact: true }).click();
		await pane.getByRole("heading", { name: "Invalid IssueRoadmap.md" }).waitFor();
		assert.equal(await schema.or(markdown).count(), 0);
		const jump = pane.getByRole("button", { name: "Line 84: Chunk 1 already appears on line 3.", exact: true });
		await jump.waitFor();
		await pane.locator("pre code span[style*='color']").filter({ hasText: "const" }).waitFor();
		await pane.getByText("Diagram", { exact: true }).waitFor();
		assert.equal(await pane.locator("img").count(), 0);
		await assertFits();
		const target = pane.locator("[data-invalid-line]").filter({ hasText: "Duplicate release" });
		const main = await pane.boundingBox();
		const start = await target.boundingBox();
		assert.ok(main && start && start.y >= main.y + main.height, "The duplicate starts below the reading pane");
		assert.equal(await pane.evaluate((element) => element.scrollTop), 0);
		await jump.click();
		await target.and(page.locator(":focus")).waitFor();
		assert.ok(await pane.evaluate((element) => element.scrollTop > 0));
		const end = await target.boundingBox();
		// Chromium rounds the scroll offset to CSS pixels even for fractional line heights.
		assert.ok(
			end && end.y >= main.y - 1 && end.y + end.height <= main.y + main.height + 1,
			"Jump reveals the duplicate",
		);
		assert.deepEqual(unexpected, [], "Roadmap Refresh and jump read no comparison or embedded image");
	} finally {
		page.off("request", recordRequest);
	}
}

async function verifyInstalledChunkPlans(browser: Browser, deps: Deps, screenshots: string) {
	const { address, workspace, sourceState } = deps;
	const issue = "plans/Browser/777-picker # % ? café";
	const nextIssue = `plans/Browser/777-${"second-issue-".repeat(14)}café`;
	const foreignIssue = "plans/Other/777-Unavailable";
	const nextPlan = `${nextIssue}/11-New scope/ChunkPlan.md`;
	const planA = `${issue}/09-Preview/ChunkPlan.md`;
	const planB = `${issue}/10-Next/ChunkPlan.md`;
	const older = `${issue}/02-Older/ChunkPlan.md`;
	const stateRelativePath = "docs/forge/workspace/.local/state.json";
	const statePath = join(workspace, stateRelativePath);
	const ignorePath = join(dirname(statePath), ".gitignore");
	const originalState = existsSync(statePath) ? readFileSync(statePath) : undefined;
	const originalIgnore = existsSync(ignorePath) ? readFileSync(ignorePath) : undefined;
	const fixtureParents = [
		dirname(statePath),
		join(workspace, "plans/Browser"),
		join(workspace, "plans/Other"),
		join(workspace, "plans"),
	].filter((path) => !existsSync(path));
	const updatePath = "app/plan-preview-update.md";
	const createPath = "app/plan-preview-create.md";
	const deletePath = "app/plan-preview-delete.md";
	const refusedPath = "app/plan-preview-missing.md";
	const notes = "  - Preview café 🧪\n";
	const baseline = "Baseline 🧪\r\n";
	const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, hasTouch: true });
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	page.setDefaultTimeout(10_000);
	const write = (path: string, value: string) => {
		mkdirSync(dirname(join(workspace, path)), { recursive: true });
		writeFileSync(join(workspace, path), value);
	};
	const planText = `# Preview\n\n## Files\n\n- CREATE \`${createPath}\`\n${notes}- UPDATE \`${updatePath}\`\n${notes}- DELETE \`${deletePath}\`\n  - Delete preview\n- DELETE \`${refusedPath}\`\n  - Missing baseline\n`;
	const views = workspaceViews(page);
	const viewer = page.getByRole("region", { name: "Selection details", exact: true });
	const chosen = async (planPath: string, path?: string) => {
		await page.waitForURL(
			(url) => url.searchParams.get("planPath") === planPath && url.searchParams.get("path") === (path ?? null),
		);
		await viewer
			.getByText(/Synthetic preview/)
			.first()
			.waitFor();
	};
	const openDefault = () => views.getByRole("button", { name: "ChunkPlan", exact: true }).click();
	const alignedHeaders = async () => {
		const [header, bar, main, filters, viewerHeader] = await Promise.all([
			page.locator("[data-workspace-header]").boundingBox(),
			views.boundingBox(),
			page.locator("main").boundingBox(),
			page.getByRole("region", { name: "Change filters" }).boundingBox(),
			viewer.locator(":scope > header").boundingBox(),
		]);
		assert.ok(header && bar && main && filters && viewerHeader);
		assert.equal(bar.y, header.y + header.height);
		assert.equal(bar.y + bar.height, main.y);
		assert.equal(bar.width, main.width);
		assert.equal(filters.y, main.y, "Filters start the navigator");
		assert.equal(filters.y, viewerHeader.y, "Filters and viewer share their top edge");
	};
	try {
		write(planA, planText);
		write(nextPlan, planText);
		write(`${foreignIssue}/01-Private/ChunkPlan.md`, planText);
		write(older, planText);
		for (let index = 0; index < 20; index++) write(`${issue}/00-Archive-${index}/ChunkPlan.md`, planText);
		write(updatePath, baseline);
		write(deletePath, "Delete baseline\n");
		mkdirSync(dirname(statePath), { recursive: true });
		const priorState = { current_issue: { directory: issue }, fixture: { preserve: true } };
		writeFileSync(statePath, JSON.stringify(priorState));
		writeFileSync(ignorePath, "*\n");
		await page.request.post(`${address}/api/configuration/reload`, { data: {} });
		const before = sourceState(workspace);
		const catalog = await page.request.get(`${address}/api/issues/current/chunk-plans`);
		assert.equal(catalog.status(), 200);
		assert.equal((await catalog.json()).defaultPlanPath, planA);
		const catalogHead = await page.request.head(`${address}/api/issues/current/chunk-plans`);
		assert.equal(catalogHead.status(), 200);
		assert.equal(catalogHead.headers()["cache-control"], "no-store");
		assert.equal(await catalogHead.text(), "");
		for (const path of ["/api/current-issue", "/api/current-issue/chunk-plans"]) {
			assert.equal((await page.request.get(`${address}${path}`)).status(), 404);
			assert.equal((await page.request.head(`${address}${path}`)).status(), 404);
		}
		assert.equal((await page.request.get(`${address}/api/issues/current`)).status(), 200);
		await page.goto(address);
		await settled(page);
		assert.equal(new URL(page.url()).searchParams.has("comparison"), false);
		await openDefault();
		await chosen(planA);
		await alignedHeaders();
		assert.equal(await page.getByRole("button", { name: "Refresh workspace", exact: true }).count(), 1);
		assert.equal(await page.getByRole("button", { name: "Refresh summary", exact: true }).count(), 0);
		const analysisResponse = await page.request.get(
			`${address}/api/changes/analysis?${new URLSearchParams({ comparison: "chunk-plan", planPath: planA })}`,
		);
		assert.equal(analysisResponse.status(), 200);
		const analysis = (await analysisResponse.json()) as WorkspaceAnalysis;
		assert.ok(analysis.nodes[createPath] && analysis.nodes[updatePath] && analysis.nodes[deletePath]);
		assert.equal(analysis.nodes[refusedPath], undefined);
		assert.deepEqual(analysis.nodes[createPath]?.markdownBytes, { base: null, current: Buffer.byteLength(notes) });
		assert.deepEqual(analysis.nodes[updatePath]?.markdownBytes, {
			base: Buffer.byteLength(baseline),
			current: Buffer.byteLength(notes + baseline),
		});
		assert.ok(
			analysis.nodes[createPath]?.signals.some(
				(signal) => signal.message === `Represented bytes: ${Buffer.byteLength(notes)}`,
			),
		);
		assert.ok(
			analysis.nodes[updatePath]?.signals.some(
				(signal) => signal.message === `Represented bytes: ${Buffer.byteLength(notes + baseline)}`,
			),
		);
		await select(page, updatePath).click();
		await chosen(planA, updatePath);
		await viewer.locator("diffs-container [data-line]").filter({ hasText: "Preview café" }).first().waitFor();
		await select(page, refusedPath).click();
		await chosen(planA, refusedPath);
		await alignedHeaders();
		await viewer
			.getByRole("status")
			.filter({ hasText: /DELETE/ })
			.waitFor();
		assert.equal(await select(page, updatePath).isVisible(), true, "Refusal preserves valid siblings");
		await select(page, deletePath).click();
		await chosen(planA, deletePath);
		await viewer.locator("diffs-container [data-line]").filter({ hasText: "Delete baseline" }).first().waitFor();
		assert.deepEqual(
			sourceState(workspace),
			before,
			"Catalog, hooks and synthetic review preserve files and Git contents",
		);

		write(planB, planText);
		const withNext = sourceState(workspace);
		await refreshAnalysis(page);
		await chosen(planA, deletePath);
		await openDefault();
		await chosen(planB);
		await page.goBack();
		await chosen(planA, deletePath);
		await page.goForward();
		await chosen(planB);
		await page.reload();
		await chosen(planB);
		await page.goto(
			`${address}/?${new URLSearchParams({ comparison: "chunk-plan", planPath: planA, path: updatePath })}`,
		);
		await chosen(planA, updatePath);
		await viewer.locator("diffs-container [data-line]").filter({ hasText: "Preview café" }).first().waitFor();
		await page.setViewportSize({ width: 360, height: 740 });
		await alignedHeaders();
		const popover = await chooseComparison(page, "All ChunkPlans");
		const olderEntry = popover.getByRole("button", { name: `Chunk 02: Older · ${older}`, exact: true });
		await olderEntry.waitFor();
		assert.ok(await popover.evaluate((element) => !element.closest("[data-workspace-shell]")), "More uses a portal");
		await page.waitForFunction(
			(element) => element && element.ownerDocument.defaultView.getComputedStyle(element).opacity === "1",
			await popover.elementHandle(),
		);
		const popoverBounds = await popover.boundingBox();
		assert.ok(
			popoverBounds && popoverBounds.y >= 0 && popoverBounds.y + popoverBounds.height <= 741,
			"Long plan catalogs stay inside the viewport",
		);
		assert.ok(
			await popover.evaluate((element) => element.scrollHeight > element.clientHeight),
			"Long catalogs scroll inside the popover",
		);
		const entryBounds = await olderEntry.boundingBox();
		assert.ok(
			entryBounds && entryBounds.x >= 0 && entryBounds.x + entryBounds.width <= 361,
			"Plan popover stays inside narrow viewport",
		);
		await page.screenshot({ path: join(screenshots, "chunk-plan-narrow-menu.png") });
		await olderEntry.click();
		await chosen(older);
		await views.getByRole("button", { name: "Changes", exact: true }).click();
		await page.waitForURL((url) => !url.searchParams.has("comparison") && !url.searchParams.has("path"));
		await views.getByRole("button", { name: "More comparisons" }).tap();
		await popover.getByRole("button", { name: "All ChunkPlans" }).tap();
		await olderEntry.waitFor();
		assert.equal(
			new URL(page.url()).searchParams.has("comparison"),
			false,
			"Touch reveals plans before committing a comparison",
		);
		await popover.getByRole("button", { name: "Retry ChunkPlans" }).scrollIntoViewIfNeeded();
		assert.ok(await popover.evaluate((element) => element.scrollTop > 0), "The end of the catalog is reachable");
		await olderEntry.tap();
		await chosen(older);
		await page.setViewportSize({ width: 1100, height: 800 });
		renameSync(join(workspace, older), join(workspace, `${older}.held`));
		try {
			await page.reload();
			await page.getByRole("alert").filter({ hasText: "Could not load change summary" }).waitFor();
			assert.equal(
				new URL(page.url()).searchParams.get("planPath"),
				older,
				"Analysis failure retains the requested source",
			);
			await views.getByTitle(older, { exact: true }).waitFor();
		} finally {
			renameSync(join(workspace, `${older}.held`), join(workspace, older));
		}
		await page.getByRole("button", { name: "Retry changes", exact: true }).click();
		await chosen(older);
		await page.getByRole("button", { name: "Expand all", exact: true }).click();
		await select(page, createPath).click();
		await chosen(older, createPath);
		await viewer.locator("diffs-container [data-line]").filter({ hasText: "Preview café" }).first().waitFor();
		assert.deepEqual(sourceState(workspace), withNext, "Refresh/history/menu reads preserve source and Git contents");
		await verifyIssueChoiceDuringReview(page, { issue, nextIssue, foreignIssue, nextPlan, screenshots });
		assert.deepEqual(JSON.parse(readFileSync(statePath, "utf8")), {
			...priorState,
			current_issue: { directory: nextIssue },
		});
		const afterChoice = sourceState(workspace);
		delete withNext.files[stateRelativePath];
		delete afterChoice.files[stateRelativePath];
		assert.deepEqual(afterChoice, withNext, "The issue selection write preserves compared files and Git contents");
		await verifyInstalledIssueView(page, deps, nextIssue, screenshots);
		assert.deepEqual(errors, []);
		console.log(
			"Installed Chromium ChunkPlans: numeric default, catalog refresh without reselection, exact encoded paths, synthetic CREATE/UPDATE/DELETE, selectable refusal, represented hook byte sizes, portal/keyboard/narrow popover, history/reload and read-only source/Git snapshots passed",
		);
		console.log(
			"Installed Chromium Issue view and chooser: direct loads, highlighted roadmap, narrow scrolling, live Refresh, linked plan and Back, developer scope, exact path, pointer/keyboard activation, focus return, persisted selection, new catalog, retained review and source/Git snapshots passed",
		);
	} finally {
		await page.close();
		for (const path of [updatePath, deletePath]) rmSync(join(workspace, path), { force: true });
		for (const path of [issue, nextIssue, foreignIssue])
			rmSync(join(workspace, path), { recursive: true, force: true });
		if (originalState) writeFileSync(statePath, originalState);
		else rmSync(statePath, { force: true });
		if (originalIgnore) writeFileSync(ignorePath, originalIgnore);
		else rmSync(ignorePath, { force: true });
		for (const path of fixtureParents) if (existsSync(path)) rmdirSync(path);
		const restored = await fetch(`${address}/api/configuration/reload`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		});
		assert.equal(restored.status, 200);
	}
}

async function expectPathHelp(page: Page, target: Locator) {
	await expectPortal(page, target, async (tooltip) => {
		assert.match(await tooltip.innerText(), /Click.*Copy path.*Drag.*Select text/s);
	});
	assert.equal(
		await target.evaluate((element) => element.ownerDocument.defaultView.getComputedStyle(element).cursor),
		"text",
		"Path prefixes retain a text-selection cursor",
	);
	await target.hover();
	assert.equal(
		await target.evaluate((element) => element.ownerDocument.defaultView.getComputedStyle(element).textDecorationLine),
		"none",
		"Path hover is restrained rather than underlined",
	);
	await page.mouse.move(1090, 1);
}

async function matrix(page: Page, nodes: AnalysisWireNode[]) {
	const table = page.getByRole("table", { name: "Matching changes by type and importance", exact: true });
	await table.waitFor();
	const types = ["code", "tests", "docs", "config", "assets"];
	const importance = ["emphasized", "normal", "deemphasized", "hidden"];
	const labels: Record<string, string> = {
		code: "Code",
		tests: "Tests",
		docs: "Docs",
		config: "Config",
		assets: "Assets",
		emphasized: "High",
		normal: "Medium",
		deemphasized: "Low",
		hidden: "None",
	};
	const columns = importance.filter((key) => nodes.some((node) => node.effectiveEmphasis.value === key));
	for (const key of importance)
		assert.equal(
			await table.getByRole("columnheader", { name: labels[key], exact: true }).count(),
			columns.includes(key) ? 1 : 0,
		);
	for (const type of ["all", ...types]) {
		const matching = type === "all" ? nodes : nodes.filter((node) => node.classification.value === type);
		const heading = table.getByRole("rowheader", { name: type === "all" ? "All" : labels[type], exact: true });
		assert.equal(await heading.count(), matching.length ? 1 : 0);
		if (!matching.length) continue;
		const cells = heading.locator("..").getByRole("cell");
		for (const [index, column] of ["all", ...columns].entries()) {
			const entries = column === "all" ? matching : matching.filter((node) => node.effectiveEmphasis.value === column);
			const expected = totals(entries);
			assert.equal(
				(await cells.nth(index).innerText()).replace(/\s/g, ""),
				expected.files ? `${expected.files}/+${expected.added}/−${expected.removed}` : "—",
			);
		}
	}
	assert.equal(await table.getByRole("button").count(), 0, "Matrix labels are informational");
	assert.ok(
		await table.evaluate((element) =>
			[...element.querySelectorAll("td > span[aria-label$='removed lines']")].every(
				(cell) => cell.ownerDocument.defaultView.getComputedStyle(cell).whiteSpace === "nowrap",
			),
		),
		"Matrix values remain on one line",
	);
}

async function treeGeometry(page: Page) {
	const icon = (path: string) => row(page, path).locator(":scope > img, :scope > span[aria-hidden=true]").first();
	const root = await icon(".").boundingBox();
	const folder = await icon("app/Tests").boundingBox();
	const file = await icon("app/tracked.txt").boundingBox();
	const app = await icon("app").boundingBox();
	const sidebar = await page.getByRole("complementary", { name: "Changes navigator", exact: true }).boundingBox();
	assert.ok(root && app && folder && file && sidebar);
	assert.equal(root.x - sidebar.x, 19, "Root icon starts 19px from the sidebar edge");
	assert.equal(app.x - root.x, 17, "Each tree depth uses one 17px icon step");
	assert.equal(folder.x, file.x, "Same-depth file and folder icons align");
	assert.equal(folder.x - app.x, 17);
	const folderName = await select(page, "app/Tests").boundingBox();
	const fileName = await select(page, "app/tracked.txt").boundingBox();
	assert.ok(folderName && fileName);
	assert.equal(folderName.x, fileName.x, "Same-depth file and folder names align");
	assert.equal(folderName.x - (folder.x + folder.width), 3, "Icon/name gap is compact");
	assert.equal((await row(page, "app").boundingBox())?.height, 25);
	const disclosure = await page.getByRole("button", { name: "Collapse app", exact: true }).boundingBox();
	assert.ok(disclosure && disclosure.x + disclosure.width <= app.x, "Disclosure stays in the icon's left gutter");
}

async function verifyInstalledCurrentIssue(browser: Browser, address: string, workspace: string, screenshots: string) {
	const stateDirectory = join(workspace, "docs/forge/workspace/.local");
	const statePath = join(stateDirectory, "state.json");
	const directoryExisted = existsSync(stateDirectory);
	const original = existsSync(statePath) ? readFileSync(statePath) : undefined;
	const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
	page.setDefaultTimeout(10_000);
	try {
		await page.goto(address);
		await settled(page);
		const header = page.locator("header[data-workspace-header]");
		const issue = header.getByRole("status", { name: "Current issue", exact: true });
		await issue.getByText("No current issue", { exact: true }).waitFor();
		mkdirSync(stateDirectory, { recursive: true });
		const directory = `plans/Team/777-${"long-issue-name-".repeat(15)}`;
		writeFileSync(statePath, JSON.stringify({ current_issue: { directory } }));
		await refreshAnalysis(page);
		const label = issue.getByText(directory, { exact: true });
		await label.waitFor();
		assert.equal(await label.getAttribute("title"), directory);
		assert.equal(await issue.getByRole("link").count(), 0);
		const response = await page.request.get(`${address}/api/issues/current`);
		assert.deepEqual(await response.json(), {
			status: "selected",
			issue: { id: "777", forgeDirectory: directory },
			stale: false,
		});
		const refreshButton = header.getByRole("button", { name: "Refresh workspace", exact: true });
		assert.equal(await refreshButton.getAttribute("title"), null);
		await expectNoTooltip(page, refreshButton, true);
		const refresh = await refreshButton.boundingBox();
		const heading = await header.getByRole("heading", { level: 1 }).boundingBox();
		const issueBounds = await issue.boundingBox();
		assert.ok(refresh && heading && issueBounds);
		assert.ok(heading.x + heading.width <= refresh.x, "Workspace switcher precedes Refresh");
		assert.ok(refresh.x + refresh.width <= issueBounds.x, "Current issue follows Refresh");
		assert.match(
			await label.evaluate((element) => element.ownerDocument.defaultView.getComputedStyle(element).fontFamily),
			/JetBrains Mono/,
		);
		await page.setViewportSize({ width: 600, height: 800 });
		assert.equal(
			await label.evaluate((element) => element.scrollWidth > element.clientWidth),
			true,
			"Long issue directory truncates",
		);
		await page.screenshot({ path: join(screenshots, "current-issue-narrow.png") });
		writeFileSync(statePath, "{invalid");
		await refreshAnalysis(page);
		await issue.getByText("(stale)", { exact: true }).waitFor();
		assert.equal(await label.isVisible(), true, "Failed reload retains the accepted path");
		rmSync(statePath);
		await refreshAnalysis(page);
		await issue.getByText("No current issue", { exact: true }).waitFor();
		writeFileSync(statePath, JSON.stringify({ current_issue: { directory: "plans/888-AnalysisFailed" } }));
		await page.route(`${address}/api/changes/analysis`, (route) => route.fulfill({ status: 503, body: "failed" }));
		await page.getByRole("button", { name: "Refresh workspace", exact: true }).click();
		await issue.getByText("plans/888-AnalysisFailed", { exact: true }).waitFor();
		await page.getByRole("button", { name: "Retry changes", exact: true }).waitFor();
		assert.equal(await issue.getByText("(stale)", { exact: true }).count(), 0);
		console.log(
			`Installed Chromium current issue: external selection Refresh, parsed ID, literal nonlinked directory, long-path truncation/hover, retained stale selection and recovery, analysis-failure isolation passed. Screenshots: ${screenshots}`,
		);
	} finally {
		await page.close();
		if (original) writeFileSync(statePath, original);
		else rmSync(statePath, { force: true });
		if (!directoryExisted) rmSync(stateDirectory, { recursive: true, force: true });
		const restored = await fetch(`${address}/api/configuration/reload`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		});
		assert.equal(restored.status, 200);
	}
}

const observed = {
	status: "reachable" as const,
	checkedAt: "2026-11-16T10:00:00.000Z",
	lastReachableAt: "2026-11-16T10:00:00.000Z",
	error: null,
	stale: false,
};

type WithPeer = (port: number, visit: (address: string, root: string) => Promise<void>) => Promise<void>;

async function verifyInstalledCrossOriginResume(
	browser: Browser,
	address: string,
	workspace: string,
	withPeer: WithPeer,
) {
	const page = await browser.newPage();
	page.setDefaultTimeout(10_000);
	const delivery = await holdReviewDelivery(page);
	const draftKey = `forge-workspace-review-draft:v1:${workspace}`;
	const key = (root: string) => `forge-workspace-location:v1:${root}`;
	const saved = (root: string) =>
		page.locator("body").evaluate((body, name) => body.ownerDocument.defaultView.localStorage.getItem(name), key(root));
	const navigation = page.getByRole("navigation", { name: "Workspaces", exact: true });
	async function switchTo(origin: string) {
		const url = `${origin}/?resume=1`;
		const [response] = await Promise.all([page.waitForResponse(url), navigation.locator(`a[href="${url}"]`).click()]);
		assert.equal(response.status(), 200);
	}
	try {
		const file = "app/tracked.txt";
		const review = `${address}/?path=${encodeURIComponent(file)}`;
		let port = 0;
		let firstRoot = "";
		let firstRecord: string | null = null;
		await withPeer(0, async (peer, root) => {
			port = Number(new URL(peer).port);
			firstRoot = root;
			const snapshot: ServerHubSelection = {
				source: { status: "selected", url: `${address}/` },
				servers: [address, peer].map((origin, i) => ({
					id: `server-${i}`,
					name: `Server ${i}`,
					url: `${origin}/`,
					workspaceRoot: null,
					availability: observed,
				})),
				lastSuccessAt: observed.checkedAt,
				error: null,
				stale: false,
			};
			await page.route("**/api/server-hub/selection", (route) => route.fulfill({ json: snapshot }));
			await page.goto(review);
			await waitSelected(page, file);
			await page.locator("header[data-workspace-header]").getByTitle(workspace, { exact: true }).waitFor();
			assert.ok(await saved(workspace));
			const canvas = page.locator("diffs-container");
			const field = canvas.getByRole("textbox", { name: "Comment on L2", exact: true });
			const reviewButton = workspaceViews(page).getByRole("button", { name: "Review", exact: true });
			const warning = page.getByText(/check the terminal before resending/i);
			await canvas.getByRole("button", { name: "Comment on L2", exact: true }).click();
			await field.fill("Unfinished inline note");
			await reviewButton.click();
			assert.match(await delivery.submit(), /Unfinished inline note/);
			assert.equal(await field.isEditable(), false);
			await switchTo(peer);
			await page.waitForURL(`${peer}/`);
			await waitSelected(page);
			assert.equal(await saved(workspace), null);
			assert.equal(await reviewButton.innerText(), "Review", "The peer has no draft from the sending workspace");
			assert.equal(await warning.count(), 0);
			await select(page, "peer.txt").click();
			await waitSelected(page, "peer.txt");
			firstRecord = await saved(root);
			assert.ok(firstRecord?.includes("peer.txt"));
			await switchTo(address);
			await page.waitForURL(review);
			await waitSelected(page, file);
			assert.equal(await saved(root), null);
			try {
				await warning.waitFor();
				assert.equal(await field.inputValue(), "Unfinished inline note");
				assert.ok(await field.isEditable(), "Returning after a pending send restores an unlocked inline editor");
				await reviewButton.click();
				const dialog = page.getByRole("dialog", { name: "Review draft", exact: true });
				await dialog.getByText(/check the terminal before resending/i).waitFor();
				await dialog.getByRole("button", { name: "Send review", exact: true }).and(page.locator(":enabled")).waitFor();
				assert.match(await dialog.locator("option:checked").innerText(), /\(t2\)/);
				await page.keyboard.press("Escape");
				await dialog.waitFor({ state: "hidden" });
				await page.getByRole("button", { name: "Dismiss review notice", exact: true }).click();
				await warning.waitFor({ state: "hidden" });
			} finally {
				await page.evaluate((key) => localStorage.removeItem(key), draftKey);
			}
			await page.goBack();
			await page.waitForURL(`${peer}/?path=peer.txt`);
			await waitSelected(page, "peer.txt");
			await page.goForward();
			await page.waitForURL(review);
			await waitSelected(page, file);
		});
		// The same origin and display name now belong to a different checkout.
		await withPeer(port, async (peer, root) => {
			assert.notEqual(root, firstRoot);
			await switchTo(peer);
			await page.waitForURL(`${peer}/`);
			await waitSelected(page);
			assert.ok(await saved(root));
			assert.equal(await saved(firstRoot), firstRecord);
		});
	} finally {
		try {
			await delivery.dispose();
			await page.unroute("**/api/server-hub/selection");
		} finally {
			await page.close();
		}
	}
}

async function checkSummaryGeometry(navigation: Locator, link: Locator, disclosure: Locator) {
	const [nav, row, toggle] = await Promise.all([
		navigation.boundingBox(),
		link.boundingBox(),
		disclosure.boundingBox(),
	]);
	assert.ok(nav && row && toggle);
	assert.ok(row.x >= nav.x && row.x + row.width <= toggle.x && toggle.x + toggle.width <= nav.x + nav.width);
	assert.ok(toggle.y < row.y + row.height && toggle.y + toggle.height > row.y, "Disclosure sits beside its workspace");
	assert.ok(await navigation.evaluate((element) => element.scrollWidth <= element.clientWidth));
}

async function verifyInstalledSwitcher(browser: Browser, address: string, workspaceName: string, screenshots: string) {
	const wideViewport = { width: 1440, height: 800 };
	const page = await browser.newPage({ viewport: wideViewport });
	page.setDefaultTimeout(10_000);
	try {
		const names = [
			"First destination",
			"Second <literal>",
			"A deliberately long workspace destination name for overflow",
			"Unobserved destination",
			"Current workspace WWWWWWWWWWWWWWW",
			"Current duplicate",
			"Last destination",
		];
		const base = `${address}/switcher-destination/`;
		const destination = `${address}/switcher-destination?resume=1`;
		const snapshot: ServerHubSelection = {
			source: { status: "selected", url: `${address}/` },
			servers: names.map((name, index) => ({
				id: `browser-${index}`,
				name,
				url: index === 6 ? base : index >= 4 ? `${address}/` : `${address}/destination-${index}/`,
				workspaceRoot: null,
				availability:
					index === 6
						? { ...observed, status: "unavailable", error: "Probe failed", stale: true }
						: index === 3
							? { status: "unknown", checkedAt: null, lastReachableAt: null, error: null, stale: true }
							: observed,
			})),
			lastSuccessAt: observed.checkedAt,
			error: null,
			stale: false,
		};
		const empty: WorkspaceAgents = { status: "available", observedAt: observed.checkedAt, coreId: "core", agents: [] };
		const tabName = "LongAgentTabName".repeat(5);
		const busy: WorkspaceAgents = {
			...empty,
			agents: [
				{ address: "pane-1", tabId: "1", tabName: "Build", kind: null, state: "working" },
				{ address: "pane-2", tabId: "2", tabName, kind: "Reviewer", state: "blocked" },
			],
		};
		await page.route(`${address}/api/workspace/agents`, (route) => route.fulfill({ json: empty }));
		await page.route(`${address}/api/workspaces/agents`, (route) => {
			const json: CrossWorkspaceAgents = {
				current: empty,
				servers: (snapshot.servers ?? []).map(({ id, name, url }, index) => {
					if (index === 6) {
						return { id, name, url, status: "unavailable", observation: null, error: "Peer offline" };
					}
					return { id, name, url, status: "available", observation: index === 0 ? busy : empty, error: null };
				}),
			};
			return route.fulfill({ json });
		});
		const issueName = "LongIssueDirectory".repeat(5);
		const repoPath = `packages/${"LongRepositoryName".repeat(4)}`;
		const current: WorkspaceSummary = {
			currentIssue: { status: "none", issue: null, stale: false },
			outgoingCommits: {
				observedAt: observed.checkedAt,
				max: 0,
				repositories: [{ path: "local", status: "available", count: 0, base: "upstream" }],
			},
		};
		const peer: WorkspaceSummary = {
			currentIssue: {
				status: "selected",
				issue: { id: "123", forgeDirectory: `plans/Browser/123-${issueName}` },
				stale: true,
			},
			outgoingCommits: {
				observedAt: observed.checkedAt,
				max: 12,
				repositories: [
					{ path: repoPath, status: "available", count: 12, base: "upstream" },
					{ path: "clean-repo", status: "available", count: 0, base: "upstream" },
					{ path: "other", status: "available", count: 3, base: "origin-main" },
				],
			},
		};
		await page.route(`${address}/api/workspaces/summaries`, (route) => {
			const json: WorkspaceSummaries = {
				current,
				servers: (snapshot.servers ?? []).map(({ id, name, url }, index) => ({
					id,
					name,
					url,
					status: "available",
					summary: index === 0 || index === 6 ? peer : current,
					error: null,
				})),
			};
			return route.fulfill({ json });
		});
		let reads = 0;
		await page.route(`${address}/api/server-hub/selection`, async (route) => {
			reads++;
			await route.fulfill({ json: snapshot });
		});
		await page.route(destination, (route) =>
			route.fulfill({
				contentType: "text/html",
				body: "<!doctype html><title>Destination</title><h1>Destination loaded</h1>",
			}),
		);
		await page.goto(`${address}/?path=.#review`);
		await settled(page);
		const header = page.locator("header[data-workspace-header]");
		const identity = header.getByRole("heading", { level: 1, exact: true });
		const trigger = header.getByRole("button", { name: `Switch workspace: ${names[4]}`, exact: true });
		const show = header.getByRole("button", { name: "Show sidebar", exact: true });
		const rail = page.getByRole("complementary", { name: "Workspace navigation", exact: true });
		const collapse = rail.getByRole("button", { name: "Collapse sidebar", exact: true });
		const navigation = rail.getByRole("navigation", { name: "Workspaces", exact: true });
		const links = navigation.getByRole("link");
		const unavailable = links.last();
		const divider = page.getByRole("separator", { name: "Resize workspace sidebar", exact: true });
		const changes = page.getByRole("separator", { name: "Resize changes sidebar", exact: true });
		const outgoing = (name: string) =>
			navigation.getByRole("button", { name: `Outgoing commits for ${name}`, exact: true });
		const counter = outgoing("First destination");
		const issue = links.first().getByText(issueName, { exact: true });
		await trigger.waitFor();
		// Summary reads do not hold Refresh disabled, so wait for the rendered observation.
		await issue.waitFor();
		assert.equal(await links.first().getAttribute("href"), `${address}/destination-0?resume=1`);
		assert.ok(await links.first().getByTitle(`${issueName} (stale)`, { exact: true }).isVisible());
		assert.equal(await links.locator("a").count(), 0);
		const destinationNames = (rows: Locator) =>
			rows.evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")?.split(" · ")[0]));
		const active = navigation.locator('a[aria-current="page"]');
		assert.deepEqual(await destinationNames(links), names);
		assert.deepEqual(await destinationNames(active), names.slice(4, 6));
		assert.ok((await links.first().innerText()).includes("First destination"));
		assert.match((await links.first().getAttribute("aria-label")) ?? "", /\breachable\b/i);
		assert.ok(
			await issue.evaluate((element) => {
				const style = element.ownerDocument.defaultView.getComputedStyle(element);
				return (
					style.textOverflow === "ellipsis" &&
					style.overflow === "hidden" &&
					element.scrollWidth > element.clientWidth &&
					element.clientHeight === Number.parseFloat(style.lineHeight)
				);
			}),
			"The full issue name stays on one ellipsized line",
		);
		assert.match(await counter.innerText(), /↑\s*12/);
		await checkSummaryGeometry(navigation, links.first(), counter);
		const staleMark = await links.first().getByText("(stale)", { exact: true }).boundingBox();
		const label = await issue.boundingBox();
		assert.ok(staleMark && label && staleMark.y === label.y && staleMark.x >= label.x + label.width);
		assert.equal(await counter.getAttribute("title"), null);
		await expectNoTooltip(page, counter, true);
		assert.match((await links.nth(3).getAttribute("aria-label")) ?? "", /unknown.*stale/i);
		assert.match((await unavailable.getAttribute("aria-label")) ?? "", /unavailable.*stale/i);
		assert.match(await links.nth(3).innerText(), /unknown.*stale/is);
		assert.match(await unavailable.innerText(), /unavailable.*stale/is);
		const agents = rail.getByRole("region", { name: "Agents", exact: true });
		const blocked = agents.getByText(`First destination / ${tabName}`);
		await blocked.waitFor();
		const mark = links.first().locator('[data-activity="blocked"]');
		assert.equal(await mark.innerText(), "!");
		assert.match((await links.nth(1).getAttribute("aria-label")) ?? "", /No agents/);
		assert.equal(await unavailable.getByText("?", { exact: true }).count(), 1);
		const contentX = (link: Locator, name: string) =>
			link.getByText(name).evaluate((element) => element.getBoundingClientRect().x);
		const firstX = await contentX(links.first(), "First destination");
		assert.equal((await blocked.boundingBox())?.x, firstX, "Agent and workspace names share one column");
		assert.equal((await issue.boundingBox())?.x, firstX, "The issue starts under its workspace name");
		assert.equal(await contentX(links.nth(1), "Second <literal>"), firstX);
		assert.equal(await contentX(unavailable, "Last destination"), firstX);
		for (const link of await links.all()) assert.equal(await link.getAttribute("title"), null);
		assert.equal(await mark.getAttribute("title"), null);
		assert.equal(await agents.locator("[title]").count(), 0);
		await expectNoTooltip(page, links.first(), true);
		await expectNoTooltip(page, mark);
		await expectNoTooltip(page, blocked);
		assert.equal(
			await rail.locator("img").evaluate((image) => "naturalWidth" in image && Number(image.naturalWidth) > 0),
			true,
			"The installed Forge emblem decodes in the sidebar",
		);
		assert.deepEqual(await rail.boundingBox(), { x: 0, y: 0, width: 244, height: wideViewport.height });
		assert.equal((await header.boundingBox())?.x, 244);
		assert.equal((await workingGeometry(page))[0]?.width, Math.round((wideViewport.width - 244) * 0.38));
		await dragDivider(page, changes, 520);
		assert.equal((await workingGeometry(page))[0]?.width, 520);
		assert.equal((await rail.boundingBox())?.width, 244);
		await dragDivider(page, divider, 300);
		const docked = await workingGeometry(page);
		assert.equal((await rail.boundingBox())?.width, 300);
		assert.equal(docked[0]?.x, 300);
		assert.equal(docked[0]?.width, 520);
		await page.screenshot({ path: join(screenshots, "sidebar-docked.png") });
		await collapse.click();
		await show.waitFor();
		assert.equal(await rail.isVisible(), false);
		assert.equal(await divider.isVisible(), false);
		assert.equal(await identity.isVisible(), true);
		assert.equal((await header.boundingBox())?.width, wideViewport.width);
		const collapsed = await workingGeometry(page);
		assert.equal(collapsed[0]?.x, 0);
		assert.ok(collapsed[2] && docked[2]);
		assert.equal(collapsed[2].width, docked[2].width + 300);
		await trigger.click();
		const picker = page.getByRole("dialog", { name: /Switch workspace/ });
		const choices = picker.getByRole("link");
		await choices.nth(4).and(page.locator(":focus")).waitFor();
		assert.deepEqual(await destinationNames(choices), names);
		assert.equal(await picker.getByRole("button").count(), 0);
		assert.equal(await choices.last().getAttribute("href"), destination);
		assert.equal(await choices.first().getByText(issueName, { exact: true }).isVisible(), true);
		assert.equal(await choices.first().getByText("!", { exact: true }).isVisible(), true);
		await page.keyboard.press("ArrowUp");
		await choices.nth(3).and(page.locator(":focus")).waitFor();
		await page.keyboard.press("Escape");
		await trigger.and(page.locator(":focus")).waitFor();
		assert.equal(await rail.isVisible(), false);
		assert.equal(page.url(), `${address}/?path=.#review`);
		assert.deepEqual(await workingGeometry(page), collapsed);
		await show.click();
		assert.deepEqual(await workingGeometry(page), docked);

		await page.setViewportSize({ width: 600, height: 740 });
		await show.waitFor();
		const narrow = await workingGeometry(page);
		const review = page.locator("main");
		const beforeOverlay = await review.boundingBox();
		await show.click();
		await collapse.and(page.locator(":focus")).waitFor();
		assert.deepEqual(await review.boundingBox(), beforeOverlay, "Opening the overlay does not shift review");
		assert.equal(await page.locator("[inert] main").count(), 1);
		await counter.click();
		const repository = navigation.getByText(repoPath, { exact: true });
		await repository.waitFor();
		assert.equal(await counter.getAttribute("aria-expanded"), "true");
		assert.ok(await repository.evaluate((element) => element.scrollWidth <= element.clientWidth));
		assert.equal(await navigation.getByText("clean-repo", { exact: true }).count(), 0);
		await checkSummaryGeometry(navigation, links.first(), counter);
		await divider.hover();
		await page.screenshot({ path: join(screenshots, "sidebar-overlay.png") });
		await counter.click();
		await repository.waitFor({ state: "hidden" });
		assert.equal(await counter.getAttribute("aria-expanded"), "false");
		// Cross both tab boundaries. Chromium may move focus to browser chrome.
		const boundaries = [
			[divider, "Tab"],
			[collapse, "Shift+Tab"],
		] as const;
		for (const [boundary, key] of boundaries) {
			await boundary.focus();
			await boundary.and(page.locator(":focus")).waitFor();
			await page.keyboard.press(key);
			assert.equal(await page.locator("[data-workspace-header] :focus, main :focus").count(), 0);
		}
		await collapse.focus();
		await page.keyboard.press("Escape");
		await show.and(page.locator(":focus")).waitFor();
		assert.deepEqual(await workingGeometry(page), narrow);
		await changes.focus();
		assert.equal(await changes.and(page.locator(":focus")).count(), 1, "Review is interactive again");
		await show.click();
		await collapse.waitFor();
		await page.mouse.click(550, 350);
		await show.and(page.locator(":focus")).waitFor();

		await page.setViewportSize({ width: wideViewport.width, height: 180 });
		await rail.waitFor();
		await links.first().hover();
		const short = await workingGeometry(page);
		const beforeScroll = await unavailable.boundingBox();
		assert.ok(beforeScroll && beforeScroll.y + beforeScroll.height > 180);
		await page.mouse.wheel(0, 1000);
		await page.waitForFunction(
			(element) => {
				const bounds = element?.getBoundingClientRect();
				return bounds && bounds.top < 180 && bounds.bottom > 0;
			},
			await agents.elementHandle(),
		);
		assert.deepEqual(await workingGeometry(page), short, "Scrolling to Agents does not move review panes");
		await unavailable.scrollIntoViewIfNeeded();
		assert.equal(reads, 1, "Resize and collapse reuse the initial snapshot");
		assert.equal(await unavailable.getAttribute("href"), destination);
		assert.equal(
			new URL(page.url()).searchParams.get("path"),
			".",
			"Review selection remains present before navigation",
		);
		await unavailable.getByText(issueName, { exact: true }).click();
		await page.waitForURL(destination);
		await page.getByRole("heading", { name: "Destination loaded", exact: true }).waitFor();
		assert.equal(
			page.url(),
			destination,
			"Unavailable destinations navigate in the same tab without the old selection or fragment",
		);
		// A replacement snapshot retains links but no longer matches the active workspace.
		snapshot.servers =
			snapshot.servers?.map((server, index) => ({
				...server,
				url: `${address}/retained-${index}/`,
				availability: { ...server.availability, stale: true },
			})) ?? null;
		snapshot.error = "Hub offline";
		snapshot.stale = true;
		await page.setViewportSize({ width: 320, height: 740 });
		await page.goto(`${address}/?path=.#review`);
		await header.getByRole("heading", { name: workspaceName, exact: true }).waitFor();
		await show.click();
		const warning = rail.locator('[data-warning="true"]');
		await expectPortal(page, warning, async (tooltip) => {
			assert.match(await tooltip.innerText(), /Hub offline.*(reload|refresh)/is);
			const bounds = await tooltip.boundingBox();
			assert.ok(bounds && bounds.width <= 320 - 16, "Failure help fits the narrow viewport");
		});
		const local = outgoing(workspaceName);
		await local.waitFor();
		assert.deepEqual((await destinationNames(links)).slice(1), names, "Active workspace precedes retained links");
		assert.equal(await active.count(), 1);
		assert.equal(await links.first().getAttribute("aria-current"), "page");
		assert.ok((await active.innerText()).includes(workspaceName));
		assert.doesNotMatch(await local.innerText(), /0/);
		await checkSummaryGeometry(navigation, active, local);
		await blocked.scrollIntoViewIfNeeded();
		assert.ok(
			await blocked.evaluate((element) => {
				const bounds = element.getBoundingClientRect();
				const style = element.ownerDocument.defaultView.getComputedStyle(element);
				return (
					bounds.height > 2 * Number.parseFloat(style.fontSize) &&
					element.scrollWidth <= element.clientWidth &&
					element.scrollHeight <= element.clientHeight &&
					bounds.left >= 0 &&
					bounds.right <= 320
				);
			}),
			"Long agent tab names wrap within the narrow overlay",
		);
		assert.ok(await agents.evaluate((element) => element.scrollWidth <= element.clientWidth));
		await local.click();
		await navigation.getByText("No outgoing commits", { exact: true }).waitFor();
		assert.equal(await navigation.getByText("local", { exact: true }).count(), 0);
		await page.setViewportSize(wideViewport);
		await divider.and(page.locator('[aria-valuenow="300"]')).waitFor();
		assert.equal(await identity.isVisible(), true, "Unmatched workspace identity remains present");
		await collapse.click();
		await show.waitFor();
		const second = `${address}/retained-1?resume=1`;
		await page.route(second, (route) =>
			route.fulfill({ contentType: "text/html", body: "<h1>Second destination loaded</h1>" }),
		);
		await page.keyboard.press("Control+k");
		const quick = page.getByRole("dialog", { name: "Quick open", exact: true });
		assert.ok(
			await quick.evaluate((element) => !element.closest("[data-workspace-shell]")),
			"Quick open uses a portal",
		);
		const link = quick.getByRole("link").nth(1);
		assert.equal(await link.getAttribute("href"), second);
		assert.equal(reads, 2, "Only the explicit document reload acquires the replacement snapshot");
		await link.click();
		await page.waitForURL(second);
		await page.getByRole("heading", { name: "Second destination loaded" }).waitFor();
	} finally {
		await page.close();
	}
}

async function verifyMrReviewLayout(page: Page, dialog: Locator) {
	const footer = dialog.locator("footer");
	const copy = footer.getByRole("button", { name: "Copy review", exact: true });
	const submit = footer.getByRole("button", { name: "Submit review", exact: true });
	const options = ["Comment only", "Make MR draft", "Approve"].map((name) =>
		footer.locator("label").filter({ has: page.getByRole("radio", { name, exact: true }) }),
	);
	for (const width of [1280, 360]) {
		await page.setViewportSize({ width, height: 800 });
		await submit.click({ trial: true });
		const box = await dialog.boundingBox();
		const row = await footer.boundingBox();
		assert.ok(box && row && box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 800);
		assert.ok(row.x >= box.x && row.x + row.width <= box.x + box.width);
		assert.ok(row.y >= box.y && row.y + row.height <= box.y + box.height + 1);
		const controls = await Promise.all(
			[...options, copy, submit].map(async (control) => {
				const bounds = await control.boundingBox();
				assert.ok(bounds && bounds.x >= row.x && bounds.x + bounds.width <= row.x + row.width);
				assert.ok(bounds.y >= row.y && bounds.y + bounds.height <= row.y + row.height + 1);
				return bounds;
			}),
		);
		for (const [index, left] of controls.entries()) {
			for (const right of controls.slice(index + 1)) {
				const wraps = left.y + left.height <= right.y;
				assert.ok(wraps || left.x + left.width <= right.x, `MR review controls overlap at ${width}px`);
				if (width === 1280) assert.ok(!wraps && right.y + right.height > left.y, "Desktop footer stays on one row");
			}
		}
	}
	await page.setViewportSize({ width: 1280, height: 800 });
}

async function verifyInstalledMergeRequest(browser: Browser, address: string, facts: WorkspaceAnalysis) {
	const page = await browser.newPage({ viewport: { width: 400, height: 800 } });
	page.setDefaultTimeout(10_000);
	const path = "app/tracked.txt";
	const pin = { kind: "gitlab-mr", repository: ".", iid: 42, versionId: 7, base: "base", head: "head" } as const;
	const updated = { ...pin, versionId: 6, head: "new-head" };
	let comparison: WorkspaceAnalysis["comparison"] = pin;
	const send = `${address}/api/changes/gitlab-mr/review`;
	let releaseReview = () => {};
	const heldReview = new Promise<void>((resolve) => {
		releaseReview = resolve;
	});
	let failAnalysis = false;
	let releaseFile = () => {};
	const heldFile = new Promise<void>((resolve) => {
		releaseFile = resolve;
	});
	try {
		await page.route("**/api/changes/gitlab-mr/resolve?*", (route) =>
			route.fulfill({ json: { kind: pin.kind, repository: pin.repository, iid: pin.iid } }),
		);
		await page.route("**/api/changes/analysis?comparison=gitlab-mr&*", (route) =>
			failAnalysis ? route.fulfill({ status: 503 }) : route.fulfill({ json: { ...facts, comparison } }),
		);
		await page.route("**/api/changes/file?comparison=gitlab-mr&*", async (route) => {
			if (failAnalysis) await heldFile;
			if (comparison !== updated) return route.fulfill({ json: { kind: "not_changed", codebases: {}, comparison } });
			const side = { path, kind: "file", mode: "100644", present: true };
			await route.fulfill({
				json: {
					kind: "text",
					codebases: {},
					comparison,
					path,
					repo: ".",
					baseline: { kind: "commit", oid: updated.base },
					context: 3,
					changeKind: "modified",
					base: side,
					current: side,
					statistics: { added: 1, removed: 0, binary: false },
					patch: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,2 +1,3 @@\n first\n+inserted\n shared context\n`,
				},
			});
		});
		await page.route(send, async (route) => {
			await heldReview;
			await route.fulfill({
				json: { status: "submitted", publishedInlineCount: 1, fallbackCount: 0, actionStatus: "none" },
			});
		});
		await page.goto(address);
		await settled(page);
		const trigger = workspaceViews(page).getByRole("button", { name: "More comparisons" });
		const originalTrigger = await trigger.elementHandle();
		assert.ok(originalTrigger);
		const dialog = page.getByRole("dialog", { name: "Open merge request", exact: true });
		const field = dialog.getByRole("textbox", { name: "GitLab MR link", exact: true });
		async function openFromKeyboard() {
			await chooseComparison(page, "Merge request");
			await field.and(page.locator(":focus")).waitFor();
		}
		await openFromKeyboard();
		await page.keyboard.press("Escape");
		await dialog.waitFor({ state: "hidden" });
		await trigger.and(page.locator(":focus")).waitFor();
		await openFromKeyboard();
		await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
		await dialog.waitFor({ state: "hidden" });
		await trigger.and(page.locator(":focus")).waitFor();
		await openFromKeyboard();
		await field.fill("https://gitlab.example/team/project/-/merge_requests/42");
		await page.keyboard.press("Enter");
		await page.waitForURL((url) => url.searchParams.get("mr") === "42");
		await dialog.waitFor({ state: "hidden" });
		await trigger.and(page.locator(":focus")).waitFor();
		assert.ok(await originalTrigger.evaluate((element) => element.isConnected));
		await workspaceViews(page).getByText("!42", { exact: true }).waitFor();
		const notice = page.getByText("New MR diff", { exact: true });
		await settled(page);
		assert.equal(await notice.count(), 0);

		await page.getByRole("button", { name: "Expand all", exact: true }).click();
		await select(page, path).click();
		await waitSelected(page, path);
		await settled(page);
		failAnalysis = true;
		const pendingFile = page.waitForRequest("**/api/changes/file?comparison=gitlab-mr&*");
		await page.getByRole("button", { name: "Refresh workspace", exact: true }).click();
		await pendingFile;
		const retry = page.getByRole("button", { name: "Retry changes", exact: true });
		await retry.waitFor();
		assert.equal(await retry.isEnabled(), false);
		releaseFile();
		await retry.and(page.locator(":enabled")).waitFor();

		failAnalysis = false;
		comparison = updated;
		const beforeRetry = await workingGeometry(page);
		await retry.click();
		await notice.waitFor();
		assert.deepEqual(await workingGeometry(page), beforeRetry);
		await settled(page);
		await waitSelected(page, path);
		await page.setViewportSize({ width: 1280, height: 800 });
		const canvas = page.locator("diffs-container");
		const context = { name: "Comment on L3", exact: true };
		const text = "Check this context line";
		await canvas.getByRole("button", context).click();
		await canvas.getByRole("textbox", context).fill(text);
		const beforeSubmit = await workingGeometry(page);
		const review = workspaceViews(page).getByRole("button", { name: /^Review\b/ });
		await review.click();
		const draft = page.getByRole("dialog", { name: "Review draft", exact: true });
		await verifyMrReviewLayout(page, draft);
		const [request] = await Promise.all([
			page.waitForRequest(send),
			draft.getByRole("button", { name: "Submit review", exact: true }).click(),
		]);
		assert.equal(request.method(), "POST");
		assert.deepEqual(request.postDataJSON(), {
			repository: ".",
			iid: 42,
			versionId: 6,
			action: "comment",
			comments: [
				{ path, side: "current", line: 3, oldLine: 2, newLine: 3, quote: "shared context", text, versionId: 6 },
			],
		});
		await draft.getByRole("button", { name: "Close review" }).click();
		await draft.waitFor({ state: "hidden" });
		const outcome = page.getByRole("status").filter({ hasText: /^MR \. !42: / });
		await outcome.waitFor();
		const pending = await outcome.innerText();
		assert.deepEqual(await workingGeometry(page), beforeSubmit, "Pending MR notice leaves the panes fixed");
		releaseReview();
		await outcome.filter({ hasNotText: pending }).waitFor();
		assert.equal(await review.innerText(), "Review");
		assert.deepEqual(await workingGeometry(page), beforeSubmit, "Submitted MR notice leaves the panes fixed");
		console.log(
			"Installed Chromium MR picker, Retry version transition, context-line submission, responsive footer and floating notices passed",
		);
	} finally {
		releaseReview();
		releaseFile();
		await page.close();
	}
}

async function verifyInstalledCommits(browser: Browser, address: string, baseline: string) {
	const page = await browser.newPage({ viewport: { width: 400, height: 800 } });
	page.setDefaultTimeout(10_000);
	const path = "app/tracked.txt";
	const viewer = page.getByRole("region", { name: "Selection details", exact: true });
	const views = workspaceViews(page);
	const trigger = views.getByRole("button", { name: "More comparisons" });
	const refresh = page
		.locator("header[data-workspace-header]")
		.getByRole("button", { name: "Refresh workspace", exact: true });
	const dialog = page.getByRole("dialog", { name: "Compare commits", exact: true });
	const repository = dialog.getByRole("combobox", { name: "Repository", exact: true });
	const notice = page.getByText("New commit pair", { exact: true });
	const localAnalysis = "**/api/changes/analysis?comparison=git-commits&*";
	async function openFromKeyboard() {
		await chooseComparison(page, "Commits");
		await repository.and(page.locator(":focus")).waitFor();
	}
	async function dismissed() {
		await dialog.waitFor({ state: "hidden" });
		await trigger.and(page.locator(":focus")).waitFor();
	}
	try {
		await page.goto(address);
		await settled(page);
		const workingUrl = page.url();
		await openFromKeyboard();
		assert.equal(await dialog.evaluate((element) => element.closest("main")), null, "Dialog uses the Mantine portal");
		assert.equal(await repository.inputValue(), ".");
		assert.deepEqual(
			await repository
				.locator("option")
				.evaluateAll((options) => options.map((option) => option.getAttribute("value"))),
			[".", "nested"],
		);
		await page.keyboard.press("Escape");
		await dismissed();
		await openFromKeyboard();
		await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
		await dismissed();
		assert.equal(page.url(), workingUrl);

		await openFromKeyboard();
		const commit = dialog.getByRole("textbox", { name: "Commit", exact: true });
		await commit.fill("HEAD");
		const singleResponse = page.waitForResponse(localAnalysis);
		await commit.press("Enter");
		const single = await singleResponse;
		assert.equal(single.status(), 200);
		assert.deepEqual(Object.fromEntries(new URL(single.url()).searchParams), {
			comparison: "git-commits",
			repo: ".",
			mode: "single",
			commit: "HEAD",
		});
		const singleFacts = (await single.json()) as WorkspaceAnalysis;
		assert.deepEqual(singleFacts.comparison, { kind: "git-commits", repository: ".", base: null, head: baseline });
		await dismissed();
		await page.getByRole("button", { name: "Expand all", exact: true }).click();
		await select(page, path).click();
		await waitSelected(page, path);
		await viewer.locator("diffs-container [data-line]").filter({ hasText: "original" }).first().waitFor();
		await viewer.getByText("File observation", { exact: true }).click();
		await viewer.getByText(/Baseline: Empty Git tree/).waitFor();
		await settled(page);
		const singleUrl = page.url();
		assert.equal(await notice.count(), 0);

		await openFromKeyboard();
		assert.equal(await commit.inputValue(), "HEAD");
		const singleMode = dialog.getByRole("radio", { name: "Single commit", exact: true });
		await singleMode.press("ArrowRight");
		const base = dialog.getByRole("textbox", { name: "Base", exact: true });
		const head = dialog.getByRole("textbox", { name: "Head", exact: true });
		const longHead = `HEAD${"~0".repeat(75)}`;
		await base.fill(baseline);
		await head.fill(longHead);
		const rangeResponse = page.waitForResponse(localAnalysis);
		await head.press("Enter");
		const range = await rangeResponse;
		assert.equal(range.status(), 200);
		assert.deepEqual(Object.fromEntries(new URL(range.url()).searchParams), {
			comparison: "git-commits",
			repo: ".",
			mode: "range",
			base: baseline,
			head: longHead,
		});
		const rangeFacts = (await range.json()) as WorkspaceAnalysis;
		assert.deepEqual(rangeFacts.comparison, { kind: "git-commits", repository: ".", base: baseline, head: baseline });
		await dismissed();
		await viewer.getByText("There are no changed entries in this commit comparison.", { exact: true }).waitFor();
		await settled(page);
		const rangeUrl = page.url();
		assert.equal(new URL(rangeUrl).searchParams.has("path"), false);
		const label = `Commits · . · ${baseline} → ${longHead}`;
		const identity = views.getByTitle(label, { exact: true }).getByText(label, { exact: true });
		assert.ok(
			await identity.evaluate(
				(element) =>
					element.clientWidth > 0 &&
					element.scrollWidth > element.clientWidth &&
					element.ownerDocument.defaultView.getComputedStyle(element).textOverflow === "ellipsis",
			),
			"Long ranges truncate in place",
		);
		assert.ok(
			await views.evaluate(
				(element) =>
					element.scrollWidth <= element.clientWidth && element.ownerDocument.documentElement.scrollWidth <= 400,
			),
			"No horizontal overflow",
		);

		await page.goBack();
		await waitSelected(page, path);
		assert.equal(page.url(), singleUrl);
		await page.goForward();
		await viewer.getByText("There are no changed entries in this commit comparison.", { exact: true }).waitFor();
		await page.reload();
		await viewer.getByText("There are no changed entries in this commit comparison.", { exact: true }).waitFor();
		assert.equal(page.url(), rangeUrl);
		assert.equal(await notice.count(), 0);

		const missingHead = `missing-${"x".repeat(220)}`;
		const missingUrl = new URL(rangeUrl);
		missingUrl.searchParams.set("head", missingHead);
		const unavailableResponse = page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === "/api/changes/analysis" &&
				new URL(response.url()).searchParams.get("head") === missingHead,
		);
		await page.goto(missingUrl.href);
		assert.equal((await unavailableResponse).status(), 503);
		const recovery = page.getByRole("alert").filter({ hasText: "If Git objects are missing" });
		await recovery.waitFor();
		assert.ok((await recovery.textContent())?.includes(missingHead), "Recovery identifies the full requested ref");
		assert.ok(
			await recovery.evaluate((element) => element.scrollWidth <= element.clientWidth),
			"The unavailable ref wraps within the narrow navigator",
		);
		assert.equal(page.url(), missingUrl.href);
		await page.goBack();
		await viewer.getByText("There are no changed entries in this commit comparison.", { exact: true }).waitFor();
		assert.equal(page.url(), rangeUrl);

		// Isolate the browser response to a resolved pair change after exercising real Git reads.
		const before = await workingGeometry(page);
		await page.route(localAnalysis, (route) =>
			route.fulfill({
				json: {
					...rangeFacts,
					comparison: { kind: "git-commits", repository: ".", base: "a".repeat(40), head: baseline },
				},
			}),
		);
		await settled(page);
		await tabToMore(page);
		await refresh.evaluate((element) => element.click());
		await notice.waitFor();
		await settled(page);
		assert.deepEqual(await workingGeometry(page), before);
		await trigger.and(page.locator(":focus")).waitFor();
		assert.equal(page.url(), rangeUrl);
		console.log(
			"Installed Chromium Commits picker: real root patch and empty range, keyboard/portal focus, history, reload, narrow controls and unavailable ref recovery, and controlled pair transition passed",
		);
	} finally {
		await page.close();
	}
}

export async function verifyInstalledUi(
	{ address, workspace, workspaceName, sourceState, run }: Deps,
	withPeer: WithPeer,
) {
	const tracked = join(workspace, "app/tracked.txt");
	const original = readFileSync(tracked);
	const originalTransition = readFileSync(join(workspace, "app/transition"));
	const originalMarkdown = new Map(
		["app/character-shrink.MD", "app/character-zero.md"].map((path) => [path, readFileSync(join(workspace, path))]),
	);
	const index = readFileSync(join(workspace, ".git/index"));
	const nested = join(workspace, "nested");
	const suspended = `${workspace}-suspended-repository`;
	const created = new Set<string>();
	const unusual = `app/deep/${"long-directory-".repeat(7)}/Unicode café # % ? \\ file.ts`;
	const screenshots = mkdtempSync(join(tmpdir(), "forge-navigator-chromium-"));
	const longMarkdown = `app/character-${"long-name-".repeat(13)}.Md`;
	let moved = false;
	let renamed = false;
	let transitioned = false;
	function write(path: string, content: string | Buffer) {
		const target = join(workspace, path);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content);
		created.add(target);
	}
	const browser = await chromium.launch({ headless: true });
	try {
		const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
		page.setDefaultTimeout(10_000);
		await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: address });
		const pageErrors: string[] = [];
		const consoleErrors: string[] = [];
		const rejectedFilePaths: string[] = [];
		const apiRequests: string[] = [];
		const assets: string[] = [];
		const assetResponses: { path: string; status: number; type: string }[] = [];
		const failedRequests: { url: string; error?: string }[] = [];
		page.on("pageerror", (error) => pageErrors.push(error.message));
		page.on("console", (message) => {
			if (message.type() === "error" && /status of 400/.test(message.text())) {
				const rejected = new URL(message.location().url);
				if (rejected.pathname === "/api/changes/file" && rejected.searchParams.get("path") === unusual) return;
			}
			if (message.type() === "error" && !/the server responded with a status of 500/.test(message.text()))
				consoleErrors.push(message.text());
		});
		page.on("requestfailed", (request) =>
			failedRequests.push({ url: request.url(), error: request.failure()?.errorText }),
		);
		page.on("response", (response) => {
			const url = new URL(response.url());
			const path = url.pathname;
			if (response.status() === 400) {
				assert.equal(path, "/api/changes/file");
				assert.equal(url.searchParams.get("path"), unusual);
				assert.equal(url.searchParams.get("context"), "3");
				rejectedFilePaths.push(url.searchParams.get("path") ?? "");
			}
			if (path.startsWith("/assets/"))
				assetResponses.push({ path, status: response.status(), type: response.headers()["content-type"] ?? "" });
		});
		page.on("request", (request) => {
			const url = new URL(request.url());
			assert.equal(url.origin, address, "Assets and data must remain local");
			if (url.pathname.startsWith("/api/")) apiRequests.push(url.pathname);
			if (url.pathname.startsWith("/assets/")) assets.push(url.pathname);
		});
		const before = sourceState(workspace);
		assert.equal((await page.goto(address))?.status(), 200);
		await page.getByRole("heading", { name: workspaceName, exact: true }).waitFor();
		await settled(page);
		assert.equal(
			Number(await page.getByRole("separator", { name: "Resize changes sidebar" }).getAttribute("aria-valuenow")),
			400,
			"Ordinary desktop default retains the 400px floor",
		);
		const favicon = await page.locator('link[rel="icon"]').getAttribute("href");
		assert.ok(favicon);
		assert.ok(favicon.startsWith("/assets/") && favicon.endsWith(".svg"));
		const faviconResponse = await page.request.get(new URL(favicon, address).href);
		assert.equal(faviconResponse.status(), 200, "Installed favicon resolves through bundled assets");
		assert.match(faviconResponse.headers()["content-type"] ?? "", /image\/svg\+xml/);
		assert.match(await faviconResponse.text(), /<svg/);
		await page.getByRole("heading", { name: "Changes", exact: true }).waitFor();
		await page.getByRole("complementary", { name: "Changes navigator" }).getByText("0 of 0", { exact: true }).waitFor();
		assert.deepEqual(sourceState(workspace), before);
		assert.equal(await page.locator("html").getAttribute("data-mantine-color-scheme"), "light");
		assert.equal(await select(page, "not-cloned").count(), 0, "Missing repositories have no analyzed tree row");
		await page.goto(`${address}/?path=not-cloned`);
		await waitSelected(page, "not-cloned");
		await page
			.getByRole("region", { name: "Selection details" })
			.getByText(/Missing at startup/i)
			.waitFor();
		assert.equal(await select(page, "nested").count(), 0, "Known-empty repositories are omitted");
		assert.equal(await page.getByText("No changed entries.", { exact: true }).count(), 0);
		await page.goto(`${address}/?path=nested`);
		await page.getByRole("heading", { name: "nested", exact: true }).waitFor();
		await waitSelected(page, "nested");
		await page
			.getByRole("region", { name: "Selection details" })
			.getByText(/No changed entries/i)
			.waitFor();

		writeFileSync(tracked, "browser refresh\nsecond line\n");
		renameSync(join(workspace, "app/old.txt"), join(workspace, "other/renamed.txt"));
		renamed = true;
		run("git", ["add", "app/old.txt", "other/renamed.txt"], workspace);
		rmSync(join(workspace, "app/transition"));
		transitioned = true;
		write("app/transition/child.txt", "directory replaces file\n");
		write("nested/browser-binary.dat", Buffer.from([0, 4, 5, 6]));
		write("app/hidden.txt", "hidden by workspace guide\n");
		write("app/tests/check.test.ts", "test content\n");
		write("app/Tests/low/only.test.ts", "low subtree content\n");
		write("app/tests/critical.txt", "restored normal\n");
		write("app/settings.json", "{}\n");
		write("app/readme.md", "browser docs\n");
		write("app/character-shrink.MD", "x\n");
		write("app/character-zero.md", "after!\n");
		write("app/character-unavailable.md", Buffer.from([0, 4, 5]));
		write(longMarkdown, "supplementary 🧪 and combining é\n");
		write("app/logo.svg", "<svg/>\n");
		write(unusual, "encoded browser path\n");
		for (let i = 0; i < 100; i++) write(`app/bulk/file-${String(i).padStart(3, "0")}.ts`, `bulk ${i}\n`);
		const edited = sourceState(workspace);
		const refresh = page.getByRole("button", { name: "Refresh workspace", exact: true });
		const analysis = await refreshAnalysis(page);
		await verifyInstalledCrossOriginResume(browser, address, workspace, withPeer);
		await verifyInstalledMergeRequest(browser, address, analysis);
		await verifyInstalledCommits(browser, address, run("git", ["rev-parse", "HEAD"], workspace).trim());
		const shrinkBase = Buffer.byteLength("before shrink 🧪\n");
		const zeroBase = Buffer.byteLength("before\n");
		for (const [path, expected, marker, description] of [
			[
				"app/readme.md",
				{ base: null, current: Buffer.byteLength("browser docs\n") },
				"0.0",
				"Markdown size: 0.0 KiB (added)",
			],
			[
				"app/character-shrink.MD",
				{ base: shrinkBase, current: Buffer.byteLength("x\n") },
				"0.0",
				"Markdown size: 0.0 KiB (minor change)",
			],
			[
				"app/character-zero.md",
				{ base: zeroBase, current: Buffer.byteLength("after!\n") },
				"0.0",
				"Markdown size: 0.0 KiB (unchanged)",
			],
			["app/character-unavailable.md", null, "—", "Markdown size unavailable"],
			[
				longMarkdown,
				{ base: null, current: Buffer.byteLength("supplementary 🧪 and combining é\n") },
				"0.0",
				"Markdown size: 0.0 KiB (added)",
			],
		] as const) {
			assert.deepEqual(analysis.nodes[path]?.markdownBytes, expected);
			const button = select(page, path);
			await button.waitFor();
			assert.equal(await button.evaluate((element) => element.nextElementSibling?.textContent), marker);
			assert.equal(await button.getAttribute("aria-description"), description);
		}
		assert.equal(analysis.nodes.app?.markdownBytes, undefined, "Markdown byte facts have no folder aggregate");
		assert.equal(analysis.nodes["app/tracked.txt"]?.markdownBytes, undefined);
		for (const width of [1100, 360]) {
			await page.setViewportSize({ width, height: 800 });
			const button = select(page, longMarkdown);
			await button.scrollIntoViewIfNeeded();
			const geometry = await button.evaluate((element) => {
				const marker = element.nextElementSibling;
				if (!marker) throw new Error("Missing Markdown size marker");
				const name = element.getBoundingClientRect();
				const count = marker.getBoundingClientRect();
				const row = element.closest("[data-path]")?.getBoundingClientRect();
				return {
					nameRight: name.right,
					markerLeft: count.left,
					markerRight: count.right,
					markerWidth: count.width,
					rowRight: row?.right ?? 0,
					truncated: element.scrollWidth > element.clientWidth,
				};
			});
			assert.ok(geometry.truncated, "Long Markdown name truncates");
			assert.ok(
				geometry.markerLeft >= geometry.nameRight && geometry.markerLeft - geometry.nameRight <= 5,
				"Markdown size marker immediately follows the name",
			);
			assert.ok(
				geometry.markerWidth > 0 && geometry.markerRight <= geometry.rowRight,
				"Markdown size marker survives filename truncation",
			);
			await page.screenshot({ path: join(screenshots, `characters-${width}.png`) });
		}
		await page.setViewportSize({ width: 1100, height: 800 });
		const changes = Object.values(analysis.nodes).filter((node) => node.kind);
		const all = totals(changes);
		const visible = totals(changes.filter((node) => node.effectiveEmphasis.value !== "hidden"));
		const initiallyShown = totals(
			changes.filter((node) => node.effectiveEmphasis.value !== "hidden" && !node.path.startsWith("app/Tests/")),
		);
		await summary(page, "Shown changes", initiallyShown.files, initiallyShown.removed, initiallyShown.added);
		await page.getByRole("button", { name: "Expand app/Tests", exact: true }).waitFor();
		assert.equal(await select(page, "app/Tests/low/only.test.ts").count(), 0, "Low matching branches start collapsed");
		await summary(page, ". visible subtree", visible.files, visible.removed, visible.added);
		await page
			.getByRole("complementary", { name: "Changes navigator" })
			.getByText(`${visible.files} of ${all.files}`, { exact: true })
			.waitFor();
		await expectPortal(page, page.getByRole("button", { name: "Shown", exact: true }), async (tooltip) => {
			await tooltip
				.getByText(
					"Matching files outside collapsed folders. Collapsed descendants are excluded; scrolling does not affect this total.",
					{ exact: true },
				)
				.waitFor();
		});
		await page.getByRole("button", { name: "Collapse all", exact: true }).click();
		await summary(page, "Shown changes", 0, 0, 0);
		await summary(page, ". visible subtree", visible.files, visible.removed, visible.added);
		await page.getByRole("button", { name: "Expand .", exact: true }).click();
		await page.getByRole("button", { name: "Expand app", exact: true }).waitFor();
		const beforeDisclosureUrl = page.url();
		await page
			.locator("body")
			.evaluate((element) =>
				element.ownerDocument.defaultView.navigator.clipboard.writeText("disclosure must not copy"),
			);
		await page.getByRole("button", { name: "Expand app", exact: true }).click({ modifiers: ["Control"] });
		await select(page, "app/Tests/low/only.test.ts").waitFor();
		await page.getByRole("button", { name: "Collapse app/Tests", exact: true }).click();
		assert.equal(await select(page, "app/Tests/low/only.test.ts").count(), 0);
		await page.getByRole("button", { name: "Collapse app", exact: true }).click({ modifiers: ["Control"] });
		await select(page, "app/Tests/low/only.test.ts").waitFor();
		assert.equal(page.url(), beforeDisclosureUrl, "Recursive disclosure preserves selection and navigation");
		assert.equal(
			await page
				.locator("body")
				.evaluate((element) => element.ownerDocument.defaultView.navigator.clipboard.readText()),
			"disclosure must not copy",
		);
		await page.getByRole("button", { name: "Expand all", exact: true }).click();
		await select(page, "app/Tests/low/only.test.ts").waitFor();
		await summary(page, "Shown changes", visible.files, visible.removed, visible.added);
		const withoutTransitionChildren = totals(
			changes.filter((node) => node.effectiveEmphasis.value !== "hidden" && !node.path.startsWith("app/transition/")),
		);
		assert.ok(analysis.nodes["app/transition"]?.kind, "Transition has an own change and children");
		await page.getByRole("button", { name: "Collapse app/transition", exact: true }).click();
		await summary(
			page,
			"Shown changes",
			withoutTransitionChildren.files,
			withoutTransitionChildren.removed,
			withoutTransitionChildren.added,
		);
		await page.getByRole("button", { name: "Expand app/transition", exact: true }).click();
		await summary(page, "Shown changes", visible.files, visible.removed, visible.added);
		assert.equal(await select(page, ".").innerText(), workspaceName);
		assert.equal(analysis.nodes["app/tests/check.test.ts"]?.classification.value, "tests");
		await page.getByRole("button", { name: "Tests", exact: true }).click();
		assert.equal(await select(page, "app/tests/check.test.ts").count(), 0);
		assert.equal(await select(page, "app/tests").count(), 0, "Last matching Tests descendant prunes its ancestor");
		await select(page, "app/tracked.txt").waitFor();
		await page.getByRole("button", { name: "Tests", exact: true }).click();
		await select(page, "app/tests/check.test.ts").waitFor();
		assert.equal(analysis.nodes["app/tests/check.test.ts"]?.effectiveEmphasis.value, "deemphasized");
		assert.equal(analysis.nodes["app/tests/critical.txt"]?.effectiveEmphasis.value, "normal");
		assert.equal(analysis.nodes["app/tracked.txt"]?.effectiveEmphasis.value, "emphasized");
		assert.equal(analysis.nodes["app/hidden.txt"]?.effectiveEmphasis.value, "hidden");
		assert.deepEqual(analysis.nodes.nested?.signalCounts, { notice: 1, warning: 1 });
		assert.deepEqual(
			analysis.nodes.nested?.signals.map(({ severity, message }) => ({ severity, message })),
			[{ severity: "notice", message: "Nested repository notice" }],
		);
		assert.deepEqual(analysis.nodes["app/hidden.txt"]?.signals[0]?.location, { side: "current", line: 1, column: 2 });
		assert.deepEqual(analysis.nodes["other/renamed.txt"]?.signals[0]?.location, { side: "base", line: 1, column: 3 });
		assert.equal(analysis.nodes.app?.signals[0]?.message, "Direct folder notice");
		assert.deepEqual(sourceState(workspace), edited);
		await waitSelected(page, "nested");
		assert.equal(
			await select(page, "nested").getAttribute("aria-pressed"),
			"true",
			"Repository placeholder upgrades without changing selection",
		);

		const nestedChanges = changes.filter((node) => node.path.startsWith("nested/"));
		await matrix(page, nestedChanges);
		await page
			.getByRole("region", { name: "Matching subtree summary" })
			.getByText(/No line changes/)
			.waitFor();
		await page.screenshot({ path: join(screenshots, "matrix-zero-lines.png") });
		await page.getByRole("button", { name: "Deselect all types and importance levels", exact: true }).click();
		await page
			.getByRole("region", { name: "Matching subtree summary" })
			.getByText(/No changes match the current filters/)
			.waitFor();
		assert.equal(await page.getByRole("table", { name: "Matching changes by type and importance" }).count(), 0);
		await page
			.getByRole("region", { name: "Matching subtree summary" })
			.getByRole("heading", { name: /Type × importance.*0 of 1 files/ })
			.waitFor();
		await page.screenshot({ path: join(screenshots, "matrix-filtered-out.png") });
		await page.getByRole("button", { name: "Select all types and importance levels", exact: true }).click();

		await select(page, "nested/browser-binary.dat").click();
		await page.getByText("Entry metadata", { exact: true }).click();
		await page
			.getByRole("region", { name: "Selection details" })
			.getByText("Binary change. Line totals are unavailable.", { exact: true })
			.waitFor();

		await page.getByRole("button", { name: "Deselect all types and importance levels", exact: true }).click();
		await summary(page, "Shown changes", 0, 0, 0);
		assert.equal(await select(page, ".").count(), 0, "No matching changes prunes the whole tree");
		assert.equal(await select(page, "not-cloned").count(), 0);
		assert.equal(await select(page, "nested").count(), 0);
		await page
			.getByRole("navigation", { name: "Changed files" })
			.getByText("No changes match the filters", { exact: true })
			.waitFor();
		await page.getByRole("button", { name: "Select all types and importance levels", exact: true }).click();
		await select(page, "nested").waitFor();
		assert.equal(
			await inspect(page, "nested", "warnings").evaluate(
				(element) => element.ownerDocument.defaultView.getComputedStyle(element).opacity,
			),
			"0.4",
			"Direct notice must not strengthen a descendant-only warning",
		);
		assert.equal(
			await inspect(page, "nested", "notices").evaluate(
				(element) => element.ownerDocument.defaultView.getComputedStyle(element).opacity,
			),
			"1",
		);
		await expectPortal(page, inspect(page, "nested", "warnings"), async (tooltip) => {
			await tooltip.getByText("Nested repository notice", { exact: true }).waitFor();
			await tooltip.getByText("Nested descendant warning", { exact: true }).waitFor();
			await tooltip.getByText("nested/", { exact: true }).waitFor();
			assert.equal(await tooltip.getByText("Severity", { exact: true }).count(), 0);
			await page.screenshot({ path: join(screenshots, "signal-tooltip.png") });
		});
		await inspect(page, "nested", "warnings").click();
		await page.waitForURL((url) => url.searchParams.get("path") === "nested");
		await signalDetails(page).getByText("Nested repository notice", { exact: true }).waitFor();
		await page.getByRole("tooltip", { name: "Signals for nested", exact: true }).waitFor({ state: "hidden" });
		await signalDetails(page).getByText("Nested descendant warning", { exact: true }).waitFor();
		await signalDetails(page)
			.getByRole("button", { name: "Inspect source nested/browser-binary.dat", exact: true })
			.click();
		await page.waitForURL((url) => url.searchParams.get("path") === "nested/browser-binary.dat");
		await page.getByRole("button", { name: "Deselect all types and importance levels", exact: true }).click();
		await summary(page, "Shown changes", 0, 0, 0);
		await signalDetails(page)
			.getByText(/filtered out/i)
			.waitFor();
		await signalDetails(page)
			.getByRole("button", { name: "Reveal file nested/browser-binary.dat", exact: true })
			.click();
		await select(page, "nested/browser-binary.dat").waitFor();
		await page.getByRole("button", { name: "Hide signal details", exact: true }).click();
		await inspect(page, "nested/browser-binary.dat", "warnings").click();
		await signalDetails(page).getByText("Nested descendant warning", { exact: true }).waitFor();
		await page.goBack();
		await waitSelected(page, "nested");
		await page.getByRole("button", { name: "Show signal details", exact: true }).waitFor();
		await page.goForward();
		await waitSelected(page, "nested/browser-binary.dat");
		await page.getByRole("button", { name: "Show signal details", exact: true }).waitFor();
		await page.getByRole("button", { name: "Deselect all types and importance levels", exact: true }).click();
		await page.getByRole("button", { name: "Code", exact: true }).click();
		await page.getByRole("button", { name: "High", exact: true }).click();
		await summary(page, "Shown changes", 1, 1, 2);
		await select(page, "app/tracked.txt").click();
		await waitSelected(page, "app/tracked.txt");
		await page.getByRole("button", { name: "High", exact: true }).click();
		await page
			.getByRole("region", { name: "Selection details" })
			.getByText(/outside the current filters/i)
			.waitFor();
		assert.equal(new URL(page.url()).searchParams.get("path"), "app/tracked.txt");
		await page.getByRole("button", { name: "None", exact: true }).click();
		await select(page, "app/hidden.txt").click();
		await waitSelected(page, "app/hidden.txt");
		await page.getByRole("button", { name: "Select all types and importance levels", exact: true }).click();
		await summary(page, "Shown changes", all.files, all.removed, all.added);
		await page.getByRole("button", { name: "Collapse app/bulk", exact: true }).click();
		await inspect(page, ".", "warnings").click();
		await signalDetails(page).getByText("Nested descendant warning", { exact: true }).waitFor();
		await signalDetails(page).getByText("Direct folder notice", { exact: true }).waitFor();
		await signalDetails(page).getByRole("button", { name: "Inspect source app", exact: true }).waitFor();
		const signals = signalDetails(page);
		const headerBeforeScroll = await page
			.getByRole("region", { name: "Selection details", exact: true })
			.getByRole("heading", { level: 2 })
			.boundingBox();
		await signals.evaluate((element) => {
			element.scrollTop = element.scrollHeight;
		});
		assert.ok(
			await signals.evaluate((element) => element.scrollTop > 0),
			"Complete signal details have bounded scrolling",
		);
		assert.deepEqual(
			await page
				.getByRole("region", { name: "Selection details", exact: true })
				.getByRole("heading", { level: 2 })
				.boundingBox(),
			headerBeforeScroll,
			"Scrolling messages preserves the selected-path header",
		);
		await signals.evaluate((element) => {
			element.scrollTop = 0;
		});
		await page.screenshot({ path: join(screenshots, "signal-details.png") });
		await signals.getByText(/^Long source message/).scrollIntoViewIfNeeded();
		await page.screenshot({ path: join(screenshots, "signal-details-long.png") });
		await page.setViewportSize({ width: 360, height: 800 });
		await signals.getByText(/^Long source message/).scrollIntoViewIfNeeded();
		assert.ok(
			await page.locator("body").evaluate((element) => element.scrollWidth <= 360),
			"Long signal content stays within the narrow viewport",
		);
		await page.screenshot({ path: join(screenshots, "signal-details-narrow.png") });
		await page.setViewportSize({ width: 1100, height: 800 });
		await signalDetails(page).getByRole("button", { name: "Inspect source app/hidden.txt", exact: true }).click();
		await waitSelected(page, "app/hidden.txt");
		await page.getByRole("button", { name: "None", exact: true }).click();
		await signalDetails(page).getByRole("button", { name: "Reveal file app/hidden.txt", exact: true }).click();
		await select(page, "app/hidden.txt").waitFor();
		await page.getByRole("button", { name: "Expand app/bulk", exact: true }).waitFor();
		await signalDetails(page)
			.getByText(/current.*1.*2/i)
			.waitFor();
		await page.getByRole("button", { name: "Expand app/bulk", exact: true }).click();
		await select(page, "other/renamed.txt").click();
		await page.getByText("Entry metadata", { exact: true }).click();
		await page
			.getByRole("region", { name: "Selection details" })
			.getByRole("paragraph")
			.filter({ hasText: "Renamed from app/old.txt" })
			.waitFor();
		await inspect(page, "other/renamed.txt", "notices").click();
		await signalDetails(page).getByText("Renamed source notice", { exact: true }).waitFor();
		await signalDetails(page)
			.getByText(/base.*1.*3/i)
			.waitFor();
		await signalDetails(page).getByRole("button", { name: "Inspect source other/renamed.txt", exact: true }).waitFor();
		await page
			.getByRole("region", { name: "Selected entry metadata" })
			.getByText(/fixture-app/)
			.waitFor();
		await page
			.getByRole("region", { name: "Selected entry metadata" })
			.getByText(/fixture-other/)
			.waitFor();
		assert.equal(
			await row(page, "app").getByRole("button", { name: "Codebase boundary: fixture-app", exact: true }).count(),
			1,
		);
		assert.equal(
			await row(page, "other").getByRole("button", { name: "Codebase boundary: fixture-other", exact: true }).count(),
			1,
		);
		assert.equal(await page.getByRole("button", { name: /repository boundary:/ }).count(), 0);
		await select(page, "app").click();
		await waitSelected(page, "app");
		const guidance = page.getByRole("table", { name: "Forge guidance", exact: true });
		assert.deepEqual(await guidance.getByRole("rowheader").allTextContents(), [
			"forge-base",
			workspaceName,
			"fixture-app",
		]);
		assert.deepEqual(await guidance.getByRole("columnheader").allTextContents(), ["Guide / scope", "Source", "Root"]);
		await guidance.getByText("Workspace parent", { exact: true }).waitFor();
		await guidance.getByText("Project folder", { exact: true }).waitFor();
		await expectPortal(page, guidance.getByText("fixture-app", { exact: true }), async (tooltip) => {
			assert.ok((await tooltip.innerText()).includes("docs/<guidance>/app"), "Guide paths remain literal tooltip text");
		});
		const codebaseBadge = row(page, "app").getByRole("button", { name: "Codebase boundary: fixture-app", exact: true });
		await expectPortal(page, codebaseBadge, async (tooltip) => {
			assert.ok((await tooltip.innerText()).includes("fixture-app codebase"));
			assert.equal(await tooltip.locator("code").innerText(), "docs/<guidance>/app");
		});
		const nameBounds = await select(page, "app").boundingBox();
		const badgeBounds = await codebaseBadge.boundingBox();
		assert.ok(
			nameBounds && badgeBounds && badgeBounds.x - nameBounds.x - nameBounds.width <= 5,
			"Codebase badge immediately follows folder name",
		);
		await guidance.getByRole("button", { name: "app", exact: true }).click();
		await waitSelected(page, "app");
		await page.screenshot({ path: join(screenshots, "folder-context.png") });
		await expectPathHelp(page, page.getByRole("button", { name: "Copy app", exact: true }));
		await page.getByRole("button", { name: "Copy app", exact: true }).click();
		assert.equal(
			await page
				.locator("body")
				.evaluate((element) => element.ownerDocument.defaultView.navigator.clipboard.readText()),
			"app",
		);
		const transition = row(page, "app/transition");
		assert.equal(await transition.count(), 1, "Changed directory transition has one canonical row");
		assert.ok(analysis.nodes["app/transition"]?.kind);
		assert.ok(analysis.nodes["app/transition"]?.children.length);

		await select(page, unusual).click();
		await waitSelected(page, unusual);
		await page
			.getByRole("region", { name: "File diff", exact: true })
			.getByRole("alert")
			.filter({ hasText: "Could not load file" })
			.waitFor();
		const headerBeforeCopy = await page.getByRole("heading", { name: unusual, exact: true }).boundingBox();
		await select(page, unusual).click({ modifiers: ["Control"] });
		await waitSelected(page, unusual);
		assert.equal(
			await page
				.getByRole("status")
				.filter({ hasText: /^Copied:/ })
				.count(),
			0,
		);
		assert.deepEqual(
			await page.getByRole("heading", { name: unusual, exact: true }).boundingBox(),
			headerBeforeCopy,
			"Successful copying does not shift the interface",
		);
		assert.equal(
			await page
				.locator("body")
				.evaluate((element) => element.ownerDocument.defaultView.navigator.clipboard.readText()),
			unusual,
		);
		const firstSegment = page.getByRole("button", { name: "Copy app", exact: true });
		const secondSegment = page.getByRole("button", { name: "Copy app/deep", exact: true });
		await secondSegment.click();
		assert.equal(
			await page
				.locator("body")
				.evaluate((element) => element.ownerDocument.defaultView.navigator.clipboard.readText()),
			"app/deep",
		);
		await page
			.locator("body")
			.evaluate((element) =>
				element.ownerDocument.defaultView.navigator.clipboard.writeText("selection must not copy"),
			);
		await firstSegment.scrollIntoViewIfNeeded();
		const firstBounds = await firstSegment.boundingBox();
		const secondBounds = await secondSegment.boundingBox();
		assert.ok(firstBounds && secondBounds);
		await page.mouse.move(firstBounds.x + 1, firstBounds.y + firstBounds.height / 2);
		await page.mouse.down();
		await page.mouse.move(secondBounds.x + secondBounds.width - 1, secondBounds.y + secondBounds.height / 2, {
			steps: 15,
		});
		await page.mouse.up();
		assert.ok(
			(await page.locator("body").evaluate((element) => element.ownerDocument.defaultView.getSelection()?.toString()))
				?.length,
			"Header path is mouse selectable",
		);
		assert.equal(
			await page
				.locator("body")
				.evaluate((element) => element.ownerDocument.defaultView.navigator.clipboard.readText()),
			"selection must not copy",
			"Selecting path text does not trigger copying",
		);
		await page
			.locator("body")
			.evaluate((element) => element.ownerDocument.defaultView.getSelection()?.removeAllRanges());
		const finalSegment = page.getByRole("button", { name: `Copy ${unusual}`, exact: true });
		await finalSegment.focus();
		await finalSegment.press("Enter");
		assert.equal(
			await page
				.locator("body")
				.evaluate((element) => element.ownerDocument.defaultView.navigator.clipboard.readText()),
			unusual,
		);
		await waitSelected(page, unusual);
		await page.locator("body").evaluate((element) =>
			Object.defineProperty(element.ownerDocument.defaultView.navigator.clipboard, "writeText", {
				configurable: true,
				value: async () => {
					throw new Error("Clipboard fixture unavailable");
				},
			}),
		);
		const beforeCopyFailure = await workingGeometry(page);
		await select(page, unusual).click({ modifiers: ["Control"] });
		await page.getByRole("alert").filter({ hasText: "Could not copy path" }).waitFor();
		assert.deepEqual(
			await workingGeometry(page),
			beforeCopyFailure,
			"Clipboard failure leaves all working panes fixed",
		);
		await waitSelected(page, unusual);
		await page.getByRole("button", { name: "Dismiss", exact: true }).click();
		await page.getByRole("alert").filter({ hasText: "Could not copy path" }).waitFor({ state: "hidden" });
		await page
			.locator("body")
			.evaluate((element) =>
				Reflect.deleteProperty(element.ownerDocument.defaultView.navigator.clipboard, "writeText"),
			);
		await settled(page);
		await page.reload();
		await waitSelected(page, unusual);
		await select(page, unusual).click();
		await waitSelected(page);
		await settled(page);
		await page.goBack();
		await waitSelected(page, unusual);
		await settled(page);
		await page.goForward();
		await waitSelected(page);
		await settled(page);
		await page.goto(`${address}/?path=${encodeURIComponent(".")}`);
		await waitSelected(page, ".");
		await select(page, ".").waitFor();

		await matrix(
			page,
			changes.filter((node) => node.effectiveEmphasis.value !== "hidden"),
		);
		await page.getByRole("button", { name: "Select all types and importance levels", exact: true }).click();
		await matrix(page, changes);
		await page.screenshot({ path: join(screenshots, "matrix-all.png") });
		await page.setViewportSize({ width: 700, height: 800 });
		const matrixScroll = page.getByRole("table", { name: "Matching changes by type and importance" }).locator("..");
		assert.ok(
			await matrixScroll.evaluate(
				(element) =>
					element.scrollWidth > element.clientWidth &&
					element.ownerDocument.defaultView.getComputedStyle(element).overflowX === "auto",
			),
			"Narrow folder matrix scrolls locally",
		);
		assert.ok(
			await page.locator("body").evaluate((element) => element.scrollWidth <= 700),
			"Matrix does not widen the page",
		);
		await page.screenshot({ path: join(screenshots, "matrix-narrow.png") });
		await matrixScroll.evaluate((element) => {
			element.scrollLeft = element.scrollWidth;
		});
		assert.ok(
			await matrixScroll.evaluate((element) => element.scrollLeft > 0),
			"Last importance column remains reachable",
		);
		await page.setViewportSize({ width: 1100, height: 800 });
		await page.getByRole("button", { name: "None", exact: true }).click();
		await matrix(
			page,
			changes.filter((node) => node.effectiveEmphasis.value !== "hidden"),
		);

		await select(page, ".").click({ modifiers: ["Control"] });
		assert.equal(
			await page
				.getByRole("status")
				.filter({ hasText: /^Copied:/ })
				.count(),
			0,
		);
		assert.equal(
			await page
				.locator("body")
				.evaluate((element) => element.ownerDocument.defaultView.navigator.clipboard.readText()),
			".",
		);
		await settled(page);
		// Verify View mode (Rendered Markdown, raw Markdown, metadata-only rename) and Shift+` shortcut in Chromium.
		await page.getByRole("button", { name: "Expand all", exact: true }).click();
		await select(page, "app/readme.md").click();
		await waitSelected(page, "app/readme.md");
		await page.getByRole("button", { name: "View", exact: true }).click();
		await page.getByRole("article", { name: "Rendered Markdown" }).getByText("browser docs").waitFor();
		await page.getByRole("button", { name: "Markdown", exact: true }).click();
		await page
			.getByRole("region", { name: "File view" })
			.locator("diffs-container [data-line]")
			.filter({ hasText: "browser docs" })
			.first()
			.waitFor();
		await select(page, "other/renamed.txt").click();
		await waitSelected(page, "other/renamed.txt");
		await page
			.getByRole("region", { name: "File view" })
			.locator("diffs-container [data-line]")
			.filter({ hasText: "rename content" })
			.first()
			.waitFor();
		await page.keyboard.press("Shift+Backquote");
		const readClipboard = () =>
			page.locator("body").evaluate((element) => element.ownerDocument.defaultView.navigator.clipboard.readText());
		for (let attempt = 0; attempt < 25 && (await readClipboard()) !== "other/renamed.txt"; attempt++) {
			await new Promise((resolve) => setTimeout(resolve, 40));
		}
		assert.equal(await readClipboard(), "other/renamed.txt");
		await page.getByRole("button", { name: "Unified", exact: true }).click();
		await page.goto(`${address}/?path=${encodeURIComponent("nested")}`);
		await waitSelected(page, "nested");
		await settled(page);
		await page.goto(`${address}/?path=${encodeURIComponent("not-cloned")}`);
		await waitSelected(page, "not-cloned");
		await settled(page);
		await page.goto(`${address}/?path=${encodeURIComponent(unusual)}`);
		await waitSelected(page, unusual);
		await page.getByRole("button", { name: "Select all types and importance levels", exact: true }).click();
		await page.getByRole("button", { name: "Expand all", exact: true }).click();

		await page.getByRole("button", { name: "Collapse app/bulk", exact: true }).click();
		assert.equal(new URL(page.url()).searchParams.get("path"), unusual, "Disclosure preserves selection");
		await refreshAnalysis(page);
		await waitSelected(page, unusual);
		await page.getByRole("button", { name: "Expand app/bulk", exact: true }).waitFor();
		await page.getByRole("button", { name: "Expand app/bulk", exact: true }).click();
		const summaryColumns = await page
			.getByLabel(/^Shown changes:/)
			.locator(":scope > span")
			.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().right));
		const rootColumns = await page
			.getByLabel(/^\. visible subtree:/)
			.locator(":scope > span")
			.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().right));
		assert.deepEqual(rootColumns, summaryColumns, "Removal/addition columns align with the sidebar summary");
		const sidebar = page.getByTestId("changes-scroll");
		const detail = page.getByTestId("selection-scroll");
		await sidebar.evaluate((element) => {
			element.scrollTop = element.scrollHeight;
		});
		assert.ok(await sidebar.evaluate((element) => element.scrollTop > 0), "Substantial tree scrolls in its pane");
		await summary(page, "Shown changes", all.files, all.removed, all.added);
		assert.equal(await page.locator("html").evaluate((element) => element.scrollTop), 0);
		const detailTop = await detail.evaluate((element) => element.scrollTop);
		await sidebar.evaluate((element) => {
			element.scrollTop = 0;
		});
		assert.equal(
			await detail.evaluate((element) => element.scrollTop),
			detailTop,
			"Sidebar scrolling leaves detail scroll unchanged",
		);
		await page.setViewportSize({ width: 1440, height: 800 });
		const separator = page.getByRole("separator", { name: "Resize changes sidebar" });
		await separator.and(page.locator('[aria-valuenow="454"]')).waitFor();
		await separator.focus();
		const initialWidth = Number(await separator.getAttribute("aria-valuenow"));
		await separator.press("ArrowRight");
		assert.ok(Number(await separator.getAttribute("aria-valuenow")) > initialWidth);
		await separator.press("ArrowLeft");
		assert.equal(Number(await separator.getAttribute("aria-valuenow")), initialWidth);
		const rail = await page.getByRole("complementary", { name: "Workspace navigation" }).boundingBox();
		assert.ok(rail && rail.width === 244);
		await dragDivider(page, separator, 650);
		assert.equal(
			Number(await separator.getAttribute("aria-valuenow")),
			650,
			"Pointer resize supports widths beyond 600px",
		);
		const viewerBounds = await page.getByRole("region", { name: "Selection details", exact: true }).boundingBox();
		assert.ok(viewerBounds && viewerBounds.width >= 360, "Desktop resize preserves usable viewer space");
		const header = await page.locator("header[data-workspace-header]").boundingBox();
		assert.ok(header);
		assert.equal(header.x, rail.width);
		assert.equal(header.width, 1440 - rail.width, "Header spans the workspace beside the docked sidebar");
		const bodyDivider = await separator.boundingBox();
		assert.ok(bodyDivider && bodyDivider.y >= header.y + header.height, "Body divider starts below the header");
		const sharedWidth = await page
			.locator("main")
			.evaluate((element) =>
				element.ownerDocument.defaultView.getComputedStyle(element).getPropertyValue("--sidebar-width"),
			);
		assert.ok(Math.abs(bodyDivider.x - header.x - Number.parseFloat(sharedWidth)) < 3, "Divider follows tree width");

		const preferredWidth = Number(await separator.getAttribute("aria-valuenow"));
		assert.equal(await page.evaluate(() => localStorage.getItem("forge-sidebar-width")), String(preferredWidth));
		await page.reload();
		await settled(page);
		assert.equal(
			Number(await separator.getAttribute("aria-valuenow")),
			preferredWidth,
			"Reload restores preferred sidebar width",
		);
		await page.setViewportSize({ width: 360, height: 740 });
		await page.waitForFunction(
			(element) => Number(element?.getAttribute("aria-valuenow")) < 300,
			await separator.elementHandle(),
		);
		assert.equal(
			await page.evaluate(() => localStorage.getItem("forge-sidebar-width")),
			String(preferredWidth),
			"Viewport clamp preserves saved preference",
		);
		await treeGeometry(page);
		await page.reload();
		await settled(page);
		assert.equal(
			await page.evaluate(() => localStorage.getItem("forge-sidebar-width")),
			String(preferredWidth),
			"Narrow reload does not overwrite preference",
		);
		await page.setViewportSize({ width: 1440, height: 800 });
		await separator.and(page.locator(`[aria-valuenow="${preferredWidth}"]`)).waitFor();
		await page.setViewportSize({ width: 1100, height: 800 });
		await separator.and(page.locator('[aria-valuenow="508"]')).waitFor();
		const reviewWidth = 440;
		await dragDivider(page, separator, reviewWidth);
		assert.equal(Number(await separator.getAttribute("aria-valuenow")), reviewWidth);
		await page.addInitScript(() => {
			if (sessionStorage.getItem("forge-test-block-storage") === "yes")
				Object.defineProperty(globalThis, "localStorage", {
					configurable: true,
					get() {
						throw new DOMException("Blocked fixture", "SecurityError");
					},
				});
		});
		await page.evaluate(() => sessionStorage.setItem("forge-test-block-storage", "yes"));
		await page.reload();
		await settled(page);
		assert.equal(Number(await separator.getAttribute("aria-valuenow")), 400, "Blocked storage getter uses fallback");
		const blockedFolderToggle = page.getByRole("button", { name: "Show folder counters", exact: true });
		assert.equal(await blockedFolderToggle.getAttribute("aria-pressed"), "false");
		await blockedFolderToggle.click();
		assert.equal(await blockedFolderToggle.getAttribute("aria-pressed"), "true");
		assert.equal(
			await row(page, "app")
				.getByLabel(/^app visible subtree:/)
				.isVisible(),
			true,
		);
		await separator.focus();
		await separator.press("ArrowRight");
		assert.equal(
			Number(await separator.getAttribute("aria-valuenow")),
			420,
			"Keyboard resize survives blocked storage",
		);
		await dragDivider(page, separator, 460);
		assert.equal(Number(await separator.getAttribute("aria-valuenow")), 460, "Pointer resize survives blocked storage");
		await page.evaluate(() => sessionStorage.removeItem("forge-test-block-storage"));
		await page.reload();
		await settled(page);
		assert.equal(
			Number(await separator.getAttribute("aria-valuenow")),
			reviewWidth,
			"Blocked access did not destroy the stored width",
		);
		await page.evaluate(() =>
			Object.defineProperty(localStorage, "setItem", {
				configurable: true,
				value() {
					throw new DOMException("Quota fixture", "QuotaExceededError");
				},
			}),
		);
		await separator.focus();
		await separator.press("ArrowRight");
		assert.equal(
			Number(await separator.getAttribute("aria-valuenow")),
			reviewWidth + 20,
			"Write failures leave resizing usable",
		);
		await page.evaluate(() => Reflect.deleteProperty(localStorage, "setItem"));
		await separator.press("ArrowLeft");
		assert.equal(Number(await separator.getAttribute("aria-valuenow")), reviewWidth);
		await expectPathHelp(page, page.getByRole("button", { name: `Copy ${unusual}`, exact: true }));

		const folderToggle = page.getByRole("button", { name: "Show folder counters", exact: true });
		const folderCount = row(page, "app").getByLabel(/^app visible subtree:/);
		assert.equal(await folderToggle.getAttribute("aria-pressed"), "false");
		assert.equal(await folderCount.isVisible(), false);
		assert.equal(
			await row(page, ".")
				.getByLabel(/^\. visible subtree:/)
				.isVisible(),
			true,
		);
		assert.equal(
			await row(page, "nested")
				.getByLabel(/^nested visible subtree:/)
				.isVisible(),
			true,
		);
		const hiddenGeometry = await folderCount.evaluate((element) => {
			const rect = element.getBoundingClientRect();
			return { x: rect.x, width: rect.width };
		});
		await folderToggle.click();
		assert.equal(await folderCount.isVisible(), true);
		assert.deepEqual(
			await folderCount.evaluate((element) => {
				const rect = element.getBoundingClientRect();
				return { x: rect.x, width: rect.width };
			}),
			hiddenGeometry,
			"Hidden counters reserve the same space",
		);
		assert.equal(await page.evaluate(() => localStorage.getItem("forge-folder-counters")), "true");
		await page.reload();
		await settled(page);
		assert.equal(await folderToggle.getAttribute("aria-pressed"), "true");
		assert.equal(await folderCount.isVisible(), true);
		await page.evaluate(() =>
			Object.defineProperty(localStorage, "setItem", {
				configurable: true,
				value: () => {
					throw new Error("Storage blocked");
				},
			}),
		);
		await folderToggle.click();
		assert.equal(await folderCount.isVisible(), false, "Write failures leave toggling usable");
		await folderToggle.click();
		assert.equal(await folderCount.isVisible(), true);
		await page.evaluate(() => Reflect.deleteProperty(localStorage, "setItem"));

		await expectNoTooltip(page, page.getByLabel(/^Shown changes:/));
		await expectNoTooltip(page, row(page, ".").getByLabel(/^\. visible subtree:/));
		await expectNoTooltip(page, row(page, "app/tracked.txt").getByLabel(/^app\/tracked.txt visible subtree:/));
		await expectNoTooltip(page, select(page, "app"), true);
		await expectNoTooltip(page, select(page, "app/tracked.txt"), true);
		await treeGeometry(page);

		const countColors = (path: string) =>
			row(page, path)
				.getByLabel(`${path} visible subtree:`, { exact: false })
				.locator(":scope > span")
				.evaluateAll((elements) =>
					elements.map((element) => element.ownerDocument.defaultView.getComputedStyle(element).color),
				);
		const folderColors = await countColors("app");
		const fileColors = await countColors("app/tracked.txt");
		assert.deepEqual(folderColors, ["rgb(144, 110, 104)", "rgb(96, 120, 104)"]);
		assert.notDeepEqual(folderColors, fileColors, "Aggregate counts use desaturated colors");
		const countStyle = (target: Locator) =>
			target.evaluate((element) => {
				const style = element.ownerDocument.defaultView.getComputedStyle(element);
				return { weight: style.fontWeight, opacity: style.opacity, size: style.fontSize };
			});
		assert.deepEqual(await countStyle(row(page, "app").getByLabel(/^app visible subtree:/)), {
			weight: "400",
			opacity: "1",
			size: "10px",
		});
		assert.deepEqual(await countStyle(row(page, "app/tracked.txt").getByLabel(/^app\/tracked.txt visible subtree:/)), {
			weight: "700",
			opacity: "1",
			size: "11px",
		});
		assert.deepEqual(await countStyle(page.getByLabel(/^Shown changes:/)), {
			weight: "700",
			opacity: "1",
			size: "10px",
		});
		assert.deepEqual(
			await countColors("app/transition"),
			folderColors,
			"Changed entries with children retain aggregate treatment",
		);
		assert.deepEqual(
			await page
				.getByLabel(/^Shown changes:/)
				.locator(":scope > span")
				.evaluateAll((elements) =>
					elements.map((element) => element.ownerDocument.defaultView.getComputedStyle(element).color),
				),
			fileColors,
			"Shown totals retain ordinary count colors",
		);

		const keyboardHelp = page.getByRole("button", { name: "Keyboard help", exact: true });
		await expectPortal(page, keyboardHelp, async (tooltip) => {
			assert.match(await tooltip.innerText(), /Ctrl\s*\+\s*K/);
			assert.ok((await tooltip.getByRole("listitem").count()) >= 7, "Gesture help is a readable list");
			assert.match(
				await tooltip.innerText(),
				/Ctrl.*name.*Ctrl.*(?:triangle|disclosure).*Drag.*Enter.*Space.*(?:Left|←).*Escape/is,
			);
			const helpBounds = await tooltip.boundingBox();
			assert.ok(helpBounds && helpBounds.width <= 500, "Shortcut help stays compact");
		});
		await keyboardHelp.hover();
		await page.getByRole("tooltip").waitFor();
		await page.keyboard.press("Escape");
		await page.getByRole("tooltip").waitFor({ state: "hidden" });
		await page.mouse.move(1090, 1);
		await page.keyboard.press("Tab");
		await keyboardHelp.focus();
		await page.getByRole("tooltip").waitFor();
		await keyboardHelp.press("Escape");
		await page.getByRole("tooltip").waitFor({ state: "hidden" });
		await keyboardHelp.blur();
		await page.screenshot({ path: join(screenshots, "normal.png") });
		await page.setViewportSize({ width: 360, height: 740 });
		const quick = page.getByRole("button", { name: "Quick open", exact: true });
		await quick.locator("svg").waitFor();
		assert.equal(await quick.innerText(), "", "Narrow header keeps only the search icon");
		const width = await page
			.locator("body")
			.evaluate((element) => ({ scroll: element.scrollWidth, viewport: element.ownerDocument.defaultView.innerWidth }));
		assert.ok(width.scroll <= width.viewport, "Navigator bounds long paths at narrow widths");
		assert.equal(
			await page
				.getByRole("heading", { name: workspaceName, exact: true })
				.evaluate((element) => element.ownerDocument.defaultView.getComputedStyle(element).fontSize),
			"15px",
		);
		await page.screenshot({ path: join(screenshots, "narrow.png") });
		await page.setViewportSize({ width: 1100, height: 800 });
		await settled(page);
		await page.goto(`${address}/?path=${encodeURIComponent("app/tracked.txt")}`);
		await waitSelected(page, "app/tracked.txt");
		await inspect(page, "app/tracked.txt", "warnings").click();
		await signalDetails(page).getByText("Tracked source warning", { exact: true }).waitFor();
		const beforeRefreshFailure = await workingGeometry(page);
		const workspaceHeader = page.locator("header[data-workspace-header]");
		const heading = workspaceHeader.getByRole("heading", { name: workspaceName, exact: true });
		const beforeHeading = await heading.boundingBox();
		assert.ok(beforeHeading);
		renameSync(nested, suspended);
		moved = true;
		let releaseRefresh = () => {};
		const heldRefresh = new Promise<void>((resolve) => {
			releaseRefresh = resolve;
		});
		const analysisUrl = `${address}/api/changes/analysis`;
		await page.route(analysisUrl, async (route) => {
			await heldRefresh;
			await route.continue();
		});
		try {
			await refresh.click();
			await workspaceHeader
				.getByRole("status", { name: "Refresh status", exact: true })
				.filter({ hasText: "Updating…" })
				.waitFor();
			assert.deepEqual(await heading.boundingBox(), beforeHeading, "Updating leaves the workspace name fixed");
			assert.deepEqual(
				await workingGeometry(page),
				beforeRefreshFailure,
				"Loading feedback leaves all working panes fixed",
			);
		} finally {
			releaseRefresh();
		}
		await page.getByRole("alert").filter({ hasText: "Change summary is stale." }).waitFor();
		await page.unroute(analysisUrl);
		assert.deepEqual(await workingGeometry(page), beforeRefreshFailure, "Stale failure leaves all working panes fixed");
		await page.screenshot({ path: join(screenshots, "stale-change-summary.png") });
		await summary(page, ". visible subtree", visible.files, visible.removed, visible.added);
		await signalDetails(page).getByText("Tracked source warning", { exact: true }).waitFor();
		assert.equal(new URL(page.url()).searchParams.get("path"), "app/tracked.txt");
		renameSync(suspended, nested);
		moved = false;
		writeFileSync(tracked, original);
		const retryChanges = page.getByRole("button", { name: "Retry changes", exact: true });
		await retryChanges.and(page.locator(":enabled")).waitFor();
		await retryChanges.focus();
		assert.equal(await retryChanges.evaluate((element) => element === element.ownerDocument.activeElement), true);
		await retryChanges.press("Enter");
		await page.getByText(/This entry is unavailable in the requested comparison/i).waitFor();
		assert.equal(new URL(page.url()).searchParams.get("path"), "app/tracked.txt");
		assert.deepEqual(
			await workingGeometry(page),
			beforeRefreshFailure,
			"Navigation notices leave all working panes fixed",
		);
		assert.equal(
			await page.getByRole("alert").filter({ hasText: "Change summary is stale." }).count(),
			0,
			"Retry recovers the stale summary",
		);
		assert.equal(await signalDetails(page).count(), 0, "Disappearing source removes obsolete signal details");
		await select(page, "nested").click();
		await inspect(page, "nested", "notices").click();
		await signalDetails(page).getByText("Nested repository notice", { exact: true }).waitFor();
		rmSync(join(workspace, "nested/browser-binary.dat"), { force: true });
		await refresh.click();
		await waitSelected(page, "nested");
		await page
			.getByRole("region", { name: "Selection details" })
			.getByText(/No changed entries/i)
			.waitFor();
		assert.equal(await select(page, "nested").count(), 0, "Last change disappearing hides its repository");
		assert.equal(await signalDetails(page).count(), 0, "Surviving placeholder loses its obsolete signals");
		assert.equal(await page.getByRole("alert").count(), 0);
		await verifyInstalledDiffs({ page, address, workspace, sourceState, run, screenshots });
		assert.ok(
			assets.some((path) => path.endsWith(".woff2")),
			"Bundled font must load",
		);
		assert.ok(
			assets.some((path) => path.endsWith(".svg")),
			"Bundled icons/emblem must load",
		);
		assert.ok(assetResponses.length > 0);
		for (const asset of assetResponses) {
			assert.equal(asset.status, 200, `Asset failed: ${asset.path}`);
			if (asset.path.endsWith(".svg")) assert.match(asset.type, /image\/svg\+xml/);
			if (asset.path.endsWith(".woff2")) assert.match(asset.type, /font\/woff2/);
		}
		assert.equal(
			await page
				.locator("img")
				.evaluateAll((elements) =>
					elements.every(
						(element) =>
							"naturalWidth" in element && typeof element.naturalWidth === "number" && element.naturalWidth > 0,
					),
				),
			true,
			"Delivered emblem and image icons must decode",
		);
		await page.locator("body").evaluate((element) => element.ownerDocument.fonts.ready);
		assert.equal(
			await page.locator("body").evaluate((element) => element.ownerDocument.fonts.check('13px "JetBrains Mono"')),
			true,
			"Bundled JetBrains Mono must load successfully",
		);
		assert.ok(
			apiRequests.includes("/api/workspace") &&
				apiRequests.includes("/api/workspace/agents") &&
				apiRequests.includes("/api/workspaces/agents") &&
				apiRequests.includes("/api/workspaces/summaries") &&
				apiRequests.includes("/api/changes/analysis") &&
				apiRequests.includes("/api/changes/file/content"),
		);
		assert.ok(
			apiRequests.every(
				(path) =>
					path === "/api/workspace" ||
					path === "/api/workspace/agents" ||
					path === "/api/workspace/agents/send" ||
					path === "/api/workspaces/agents" ||
					path === "/api/workspaces/summaries" ||
					path === "/api/changes/analysis" ||
					path === "/api/changes/file" ||
					path === "/api/changes/file/content" ||
					path === "/api/server-hub/selection" ||
					path === "/api/issues/current" ||
					path === "/api/issues/current/chunk-plans" ||
					path === "/api/configuration/reload",
			),
			apiRequests.join(", "),
		);
		assert.deepEqual(pageErrors, []);
		assert.ok(
			rejectedFilePaths.length > 0,
			"The literal backslash navigation fixture has an explicitly unsupported file request",
		);
		assert.deepEqual(consoleErrors, []);
		assert.deepEqual(
			failedRequests.filter(
				(request) =>
					!(
						request.error === "net::ERR_ABORTED" &&
						(new URL(request.url).pathname === "/api/workspace/agents" ||
							new URL(request.url).pathname === "/api/workspaces/agents" ||
							new URL(request.url).pathname === "/api/workspaces/summaries" ||
							new URL(request.url).pathname === "/api/changes/file" ||
							new URL(request.url).pathname === "/api/changes/file/content" ||
							(new URL(request.url).pathname.startsWith("/assets/") &&
								new URL(request.url).pathname.endsWith(".js") &&
								assetResponses.some((asset) => asset.path === new URL(request.url).pathname && asset.status === 200)))
					),
			),
			[],
		);

		await verifyInstalledCurrentIssue(browser, address, workspace, screenshots);
		await verifyInstalledChunkPlans(browser, { address, workspace, workspaceName, sourceState, run }, screenshots);
		await verifyInstalledSwitcher(browser, address, workspaceName, screenshots);

		console.log(
			`Installed Chromium navigator: source-produced signed Markdown character markers, Unicode code points, unavailable/zero semantics, accessible meaning and desktop/narrow long-name geometry, real guide policies, importance defaults, expansion-visible Shown totals/help, filters/counts, mixed direct/descendant signals, hidden source navigation/reveal, located rename messages, bounded signal details, repository placeholders, ownership/rename/transition, encoded direct loads/history, fresh/stale recovery, retained help portals, name/counter tooltip absence, matching folder matrix/zero/empty/overflow states, authoritative guide context/order/tooltips and root navigation, deduplicated adjacent codebase badges, copyable native-selectable path prefixes, larger bold file counters, bold Shown totals, muted aggregate counters, persisted folder-counter toggle with reserved space and blocked-storage fallback, compact tree geometry, page-load workspace switching, single-line issue labels that resume workspaces, inline outgoing details, unregistered active workspace, independent docked sidebar resizing, collapse and overlay dismissal, keyboard containment, duplicate current destinations, scrollable same-tab unavailable destination navigation, workspace header stability, local assets and persisted/blocked-storage resize/scroll/narrow layout passed. Screenshots: ${screenshots}`,
		);
	} finally {
		try {
			if (moved) renameSync(suspended, nested);
			for (const target of created) rmSync(target, { force: true });
			if (transitioned) {
				rmSync(join(workspace, "app/transition"), { recursive: true, force: true });
				writeFileSync(join(workspace, "app/transition"), originalTransition);
			}
			if (renamed) renameSync(join(workspace, "other/renamed.txt"), join(workspace, "app/old.txt"));
			writeFileSync(join(workspace, ".git/index"), index);
			writeFileSync(tracked, original);
			for (const [path, content] of originalMarkdown) writeFileSync(join(workspace, path), content);
		} finally {
			await browser.close();
		}
	}
}
