import assert from "node:assert/strict";
import {
	chmodSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Locator, Page, Route } from "playwright";
import type { WorkspaceAgents } from "../../server/src/components/api-contract/index.ts";

type Deps = {
	page: Page;
	address: string;
	workspace: string;
	screenshots: string;
	sourceState(workspace: string): unknown;
	run(command: string, args: string[], cwd: string): string;
};

export async function workingGeometry(page: Page) {
	return Promise.all([
		page.getByRole("complementary", { name: "Changes navigator", exact: true }).boundingBox(),
		page.getByRole("separator", { name: "Resize changes sidebar", exact: true }).boundingBox(),
		page.getByRole("region", { name: "Selection details", exact: true }).boundingBox(),
	]);
}

// Both polls can supply the newest local observation, including after a document navigation.
export async function holdReviewDelivery(page: Page) {
	const current = (): WorkspaceAgents => ({
		status: "available",
		observedAt: new Date().toISOString(),
		coreId: "review-core",
		agents: [
			{ address: "t1", tabId: "1", tabName: "Code review", kind: "Pi", state: "working" },
			{ address: "t2", tabId: "1", tabName: "Code review", kind: "Pi", state: "working" },
		],
	});
	const held: Route[] = [];
	const local = "**/api/workspace/agents";
	const cross = "**/api/workspaces/agents";
	const send = "**/api/workspace/agents/send";
	await page.route(local, (route) => route.fulfill({ json: current() }));
	await page.route(cross, (route) => route.fulfill({ json: { current: current(), servers: null } }));
	await page.route(send, (route) => {
		held.push(route);
	});
	return {
		async submit() {
			const dialog = page.getByRole("dialog", { name: "Review draft", exact: true });
			const picker = dialog.getByRole("combobox", { name: "Recipient" });
			await picker.selectOption({ label: "Code review (t2) · Pi · Working" });
			const [request] = await Promise.all([
				page.waitForRequest(send),
				dialog.getByRole("button", { name: "Send review", exact: true }).click(),
			]);
			assert.equal(request.method(), "POST");
			const payload = request.postDataJSON();
			assert.partialDeepStrictEqual(payload, { coreId: "review-core", address: "t2" });
			await dialog
				.getByRole("button", { name: /sending/i })
				.and(page.locator(":disabled"))
				.waitFor();
			assert.ok(await picker.isDisabled());
			await dialog.getByRole("button", { name: "Close review" }).click();
			await dialog.waitFor({ state: "hidden" });
			await page.getByText(/sending/i).waitFor();
			assert.equal(held.length, 1);
			return payload.text as string;
		},
		async accept() {
			assert.equal(held.length, 1);
			const route = held[0];
			assert.ok(route);
			await route.fulfill({
				json: { status: "accepted", coreId: "review-core", address: "t2", tabName: "Reviewed changes" },
			});
			held.shift();
		},
		async dispose() {
			for (const route of held) await route.abort().catch(() => {});
			await page.unroute(send);
			await page.unroute(cross);
			await page.unroute(local);
		},
	};
}

export async function verifyInstalledDiffs({ page, address, workspace, screenshots, sourceState, run }: Deps) {
	const originals = new Map<string, { bytes: Buffer; mode: number }>();
	const created = new Set<string>();
	const renamed = new Map<string, string>();
	const index = readFileSync(join(workspace, ".git/index"));
	const objectFiles = () =>
		readdirSync(join(workspace, ".git/objects"), { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile())
			.map((entry) => join(entry.parentPath, entry.name));
	const originalObjects = new Set(objectFiles());
	const fixtureObjects = new Set<string>();
	const errors: string[] = [];
	const external: string[] = [];
	const onError = (error: Error) => errors.push(error.message);
	const onRequest = (request: { url(): string }) => {
		if (new URL(request.url()).origin !== address) external.push(request.url());
	};
	page.on("pageerror", onError);
	page.on("request", onRequest);
	function preserve(path: string) {
		if (!originals.has(path))
			originals.set(path, { bytes: readFileSync(join(workspace, path)), mode: lstatSync(join(workspace, path)).mode });
	}
	function write(path: string, value: string | Buffer, existing = false) {
		if (existing) preserve(path);
		else created.add(path);
		mkdirSync(dirname(join(workspace, path)), { recursive: true });
		writeFileSync(join(workspace, path), value);
	}
	async function selected(path: string, awaitFile = true) {
		const observation = awaitFile
			? page.waitForResponse((response) => {
					const url = new URL(response.url());
					return (
						url.pathname === "/api/changes/file" &&
						url.searchParams.get("path") === path &&
						url.searchParams.get("context") === "3"
					);
				})
			: Promise.resolve(undefined);
		const [response] = await Promise.all([
			observation,
			page.getByRole("button", { name: `Select ${path}`, exact: true }).click(),
		]);
		if (response) assert.equal(await response.finished(), null);
		await page.waitForURL((url) => url.searchParams.get("path") === path);
		await page.getByRole("region", { name: "File diff", exact: true }).waitFor();
		return response;
	}
	const diff = () => page.getByRole("region", { name: "File diff", exact: true });
	const code = () => diff().locator("diffs-container [data-line]");
	async function text(value: string) {
		await code().filter({ hasText: value }).first().waitFor();
	}
	// Start at the actual DOM click, after Playwright's locator/scroll/actionability work.
	// ResourceTiming and the next painted layout use the same browser clock.
	async function measuredSelection(path: string, marker: string, condition: string) {
		await page.locator("body").evaluate(
			(element, { path, marker }) => {
				const document = element.ownerDocument;
				const view = document.defaultView;
				const sample = { clicked: 0, readable: 0 };
				Reflect.set(globalThis, "forgeSelectionSample", sample);
				document.addEventListener(
					"click",
					function clicked(event: { target: { closest?(selector: string): typeof element } | null }) {
						const target =
							event.target && "closest" in event.target && typeof event.target.closest === "function"
								? event.target.closest("button")
								: null;
						if (target?.getAttribute("aria-label") !== `Select ${path}`) return;
						document.removeEventListener("click", clicked, true);
						sample.clicked = performance.now();
						function frame() {
							const host = document.querySelector("diffs-container");
							const line = Array.from<typeof element>(host?.shadowRoot?.querySelectorAll("[data-line]") ?? []).find(
								(element) => element.textContent?.includes(marker),
							);
							if (!line || line.getBoundingClientRect().height === 0) return void view.requestAnimationFrame(frame);
							view.requestAnimationFrame(() => {
								sample.readable = performance.now();
							});
						}
						view.requestAnimationFrame(frame);
					},
					true,
				);
			},
			{ path, marker },
		);
		const response = await selected(path);
		assert.ok(response);
		const body = (await response.json()) as { patch: string };
		await page.waitForFunction(() => Reflect.get(globalThis, "forgeSelectionSample").readable > 0);
		const timing = await page.evaluate((path) => {
			const sample = Reflect.get(globalThis, "forgeSelectionSample") as { clicked: number; readable: number };
			const resource = performance
				.getEntriesByType("resource")
				.filter((entry) => {
					const url = new URL(entry.name);
					return (
						url.pathname === "/api/changes/file" &&
						url.searchParams.get("path") === path &&
						entry.startTime >= sample.clicked
					);
				})
				.at(-1) as { startTime: number; responseStart: number; responseEnd: number } | undefined;
			if (!resource) throw new Error("Selected file has no browser ResourceTiming");
			const round = (value: number) => Math.round(value * 10) / 10;
			return {
				selectionToRequestMs: round(resource.startTime - sample.clicked),
				requestToHeadersMs: round(resource.responseStart - resource.startTime),
				requestToBodyMs: round(resource.responseEnd - resource.startTime),
				bodyToReadableFrameMs: round(sample.readable - resource.responseEnd),
				selectionToReadableFrameMs: round(sample.readable - sample.clicked),
			};
		}, path);
		console.log(
			`Installed sidebar selection: ${JSON.stringify({ path, condition, patchBytes: Buffer.byteLength(body.patch), ...timing })}`,
		);
	}
	async function wrapping(target: Locator, markers: string[], gutters: boolean) {
		const geometry = await target.evaluate(
			(element, { markers, gutters }) => {
				const root = element.shadowRoot ?? element;
				const document = element.ownerDocument;
				const view = document.defaultView;
				const hostBounds = element.getBoundingClientRect();
				function character(container: Parameters<typeof document.createTreeWalker>[0], offset: number) {
					const walker = document.createTreeWalker(container, 4 /* SHOW_TEXT */);
					for (let node = walker.nextNode(); node; node = walker.nextNode()) {
						const length = node.textContent?.length ?? 0;
						if (offset < length) {
							const range = document.createRange();
							range.setStart(node, offset);
							range.setEnd(node, offset + 1);
							return range.getBoundingClientRect();
						}
						offset -= length;
					}
					throw new Error("Missing text endpoint");
				}
				return markers.map((marker) => {
					const line = gutters
						? Array.from<typeof element>(root.querySelectorAll("[data-line]")).find((line) =>
								line.textContent?.includes(marker),
							)
						: element;
					if (!line) throw new Error(`Missing wrapped line ${marker}`);
					const contents = line.textContent ?? "";
					const endOffset = contents.indexOf(marker) + marker.length - 1;
					const startOffset = gutters ? contents.search(/\S/) : contents.lastIndexOf("\n", endOffset) + 1;
					const first = character(line, startOffset);
					const last = character(line, endOffset);
					const column = gutters ? line.closest("[data-code]") : element;
					if (!column) throw new Error("Missing code column");
					const bounds = (gutters ? column.querySelector("[data-content]") : column).getBoundingClientRect();
					const index = line.getAttribute("data-line-index");
					const gutter = gutters
						? column.querySelector(`[data-gutter] [data-line-index="${index}"] [data-line-number-content]`)
						: null;
					const gutterTop = gutter?.getBoundingClientRect().top;
					const gutterRow = gutter?.closest("[data-column-number]");
					const changedGutter = gutterRow?.getAttribute("data-line-type")?.startsWith("change-");
					const bar = changedGutter ? view.getComputedStyle(gutterRow, "::before") : undefined;
					const hasBar = bar && bar.content !== "none" && bar.content !== "normal";
					const changeBarRight = hasBar
						? gutterRow.getBoundingClientRect().left +
							Number.parseFloat(view.getComputedStyle(gutterRow).borderLeftWidth) +
							Number.parseFloat(bar.left) +
							Number.parseFloat(bar.width)
						: undefined;
					const gutterFirstGlyphLeft = gutter ? character(gutter, 0).left : undefined;
					const pane = document.querySelector('[data-testid="selection-scroll"]');
					if (!pane) throw new Error("Missing selected-file scroll pane");
					pane.scrollTop += last.bottom - pane.getBoundingClientRect().bottom + 20;
					const visibleEnd = character(line, endOffset);
					const visiblePane = pane.getBoundingClientRect();
					return {
						endpointVisible: visibleEnd.top >= visiblePane.top && visibleEnd.bottom <= visiblePane.bottom,
						hostLeft: hostBounds.left,
						hostRight: hostBounds.right,
						lineCharacters: endOffset - startOffset + 1,

						marker,
						firstX: first.x,
						lastX: last.x,
						lastRight: last.right,
						firstTop: first.top,
						lastBottom: last.bottom,
						columnLeft: bounds.left,
						columnRight: bounds.right,
						lineHeight: Number.parseFloat(view.getComputedStyle(line).lineHeight),
						gutterTop,
						gutterNumber: gutter?.textContent?.trim(),
						changeBarRight,
						gutterFirstGlyphLeft,
					};
				});
			},
			{ markers, gutters },
		);
		for (const line of geometry) {
			assert.ok(line.endpointVisible, `${line.marker} endpoint is visible after vertical pane scrolling`);
			assert.ok(
				line.firstX >= line.hostLeft - 1 &&
					line.lastRight <= line.hostRight + 1 &&
					line.columnRight <= line.hostRight + 1,
				`${line.marker} remains inside the visible renderer host: ${JSON.stringify(line)}`,
			);
			assert.ok(
				line.lastBottom - line.firstTop > line.lineHeight * 1.5,
				`${line.marker} occupies multiple visual lines`,
			);
			assert.ok(
				line.firstX >= line.columnLeft - 1 &&
					line.lastX >= line.columnLeft - 1 &&
					line.lastRight <= line.columnRight + 1,
				`${line.marker} endpoints fit its own code pane: ${JSON.stringify(line)}`,
			);
			if (gutters) {
				if (line.changeBarRight !== undefined)
					assert.ok(
						line.gutterFirstGlyphLeft !== undefined && line.gutterFirstGlyphLeft >= line.changeBarRight,
						`The first gutter digit remains clear of the change bar: ${JSON.stringify(line)}`,
					);
				assert.ok(line.gutterTop !== undefined, "Wrapped line retains its numbered gutter");
				assert.ok(
					Math.abs(line.gutterTop - line.firstTop) < line.lineHeight / 2,
					`Gutter anchors to first visual line: ${JSON.stringify(line)}`,
				);
			}
		}
		await noOverflow(target, gutters);
		console.log(
			`Installed wrapping geometry: ${JSON.stringify({ viewport: target.page().viewportSize(), gutters, sidebar: await target.page().getByRole("separator", { name: "Resize changes sidebar" }).getAttribute("aria-valuenow"), columnWidths: geometry.map((line) => Math.round(line.columnRight - line.columnLeft)), lineCharacters: geometry.map((line) => line.lineCharacters), endpointVisible: true, firstLineGutters: gutters })}`,
		);
		return geometry;
	}
	async function noOverflow(target: Locator, gutters: boolean) {
		assert.ok(
			await target
				.page()
				.getByTestId("selection-scroll")
				.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
			"Selected content fits the pane without clipping or horizontal overflow",
		);
		assert.ok(
			await target
				.page()
				.locator("body")
				.evaluate((element) => element.scrollWidth <= element.ownerDocument.defaultView.innerWidth),
			"Wrapped content fits the page",
		);
		if (gutters)
			assert.ok(
				await target
					.locator("[data-code] > [data-content]")
					.evaluateAll((elements) => elements.every((element) => element.scrollWidth <= element.clientWidth + 1)),
				"Every split/unified code column wraps within its own bounds",
			);
	}
	const draftKey = `forge-workspace-review-draft:v1:${workspace}`;
	const canvas = page.locator("diffs-container");
	const gutter = (location: string) => canvas.getByRole("button", { name: `Comment on ${location}`, exact: true });
	const editor = (location: string) => canvas.getByRole("textbox", { name: `Comment on ${location}`, exact: true });
	const preview = (location: string, note: string) =>
		canvas.getByRole("button", { name: new RegExp(`Draft.*${location}\\b.*${note}`) });
	const mode = (name: string) => page.getByRole("button", { name, exact: true }).click();
	async function focusedGutter(location: string) {
		await gutter(location).and(page.locator(":focus")).waitFor();
		assert.equal(await canvas.locator('[data-column-number][tabindex="0"]').count(), 1);
		assert.equal(await gutter(location).getAttribute("tabindex"), "0");
	}
	const typed = "Keep this\nsource line";
	async function typeComment(location: string) {
		const field = editor(location);
		await field.and(page.locator(":focus")).waitFor();
		await page.mouse.move(1, 1);
		const probe = await field.evaluateHandle((textarea) => {
			const root = textarea.closest("diffs-container").shadowRoot;
			let mutations = 0;
			const observer = new textarea.ownerDocument.defaultView.MutationObserver((records: unknown[]) => {
				mutations += records.length;
			});
			observer.observe(root, { subtree: true, attributes: true, childList: true, characterData: true });
			return () => {
				observer.disconnect();
				return {
					mutations,
					focused: textarea.ownerDocument.activeElement === textarea,
					value: textarea.value,
					caret: [textarea.selectionStart, textarea.selectionEnd],
				};
			};
		});
		// Use the active element, never a locator action that would silently refocus it.
		await page.keyboard.type("Keep");
		await page.keyboard.press("Space");
		await page.keyboard.type("this");
		await page.keyboard.press("Enter");
		await page.keyboard.type("line");
		await page.keyboard.press("Control+Home");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.type("source ");
		const caret = typed.indexOf("line");
		assert.deepEqual(await probe.evaluate((finish) => finish()), {
			mutations: 0,
			focused: true,
			value: typed,
			caret: [caret, caret],
		});
		await probe.dispose();
	}
	async function commentLayout(name: string, location: string, nextRow?: [string, string]) {
		const viewport = page.viewportSize();
		assert.ok(viewport);
		for (const width of [viewport.width, 360]) {
			await page.setViewportSize({ ...viewport, width });
			await gutter(location).evaluate((row) => row.scrollIntoView({ block: "center" }));
			await gutter(location).hover();
			const indicator = await canvas.getByText("+", { exact: true }).boundingBox();
			const digits = await gutter(location).locator("[data-line-number-content]").boundingBox();
			assert.ok(
				indicator && digits && indicator.x + indicator.width <= digits.x + 1,
				`${name}: + leaves digits visible at ${width}px`,
			);
			await noOverflow(canvas, true);
			assert.ok(
				await canvas
					.locator("[data-annotation-slot], [data-annotation-slot] textarea, [data-annotation-slot] button")
					.evaluateAll((nodes) => nodes.every((node) => node.scrollWidth <= node.clientWidth + 1)),
				`${name}: comment controls and text wrap at ${width}px`,
			);
			if (nextRow) {
				const left = await gutter(nextRow[0]).boundingBox();
				const right = await gutter(nextRow[1]).boundingBox();
				assert.ok(left && right && Math.abs(left.y - right.y) < 1, `${name}: rows align below comments at ${width}px`);
			}
		}
		await page.setViewportSize(viewport);
	}
	async function unifiedComments() {
		await gutter("L29").hover();
		// Hit the visual + even if it leaves pointer events to its gutter.
		const plus = await canvas.getByText("+", { exact: true }).boundingBox();
		assert.ok(plus);
		await page.mouse.click(plus.x + plus.width / 2, plus.y + plus.height / 2);
		await editor("L29").and(page.locator(":focus")).waitFor();
		await page.keyboard.type("temporary");
		await gutter("L30").locator("[data-line-number-content]").click();
		await typeComment("L30");
		await page.keyboard.press("Shift+ArrowLeft");
		const survivor = await editor("L30").elementHandle();
		assert.ok(survivor);
		await canvas
			.locator("[data-annotation-slot]")
			.filter({ has: page.getByRole("textbox", { name: "Comment on L29" }) })
			.getByRole("button", { name: "Remove" })
			.click();
		await focusedGutter("L29");
		assert.deepEqual(
			await editor("L30").evaluate(
				(node, previous) => [node === previous, node.value, node.selectionStart, node.selectionEnd],
				survivor,
			),
			[true, typed, typed.indexOf("line") - 1, typed.indexOf("line")],
			"Removing a preceding slot preserves the surviving textarea and its selection",
		);
		await survivor.dispose();
		await commentLayout("unified-editor", "L30");
		await canvas.getByRole("button", { name: "Done", exact: true }).click();
		await focusedGutter("L30");
		await preview("L30", "Keep this").focus();
		await page.keyboard.press("Enter");
		await editor("L30").and(page.locator(":focus")).waitFor();
		await page.keyboard.press("Control+Enter");
		await focusedGutter("L30");
		await page.keyboard.press("ArrowDown");
		await focusedGutter("L31");
		await page.keyboard.press("Enter");
		await editor("L31").and(page.locator(":focus")).waitFor();
		await page.keyboard.press("Escape");
		await focusedGutter("L31");
		await commentLayout("unified-preview", "L30");

		const line = code().filter({ hasText: "line28 = 28;" });
		await line.hover();
		const bounds = await line.boundingBox();
		assert.ok(bounds);
		const y = bounds.y + bounds.height / 2;
		await page.mouse.move(bounds.x + 5, y);
		await page.mouse.down();
		await page.mouse.move(bounds.x + 180, y, { steps: 10 });
		await page.mouse.up();
		assert.match(
			await line.evaluate((node) => node.ownerDocument.defaultView.getSelection().toString()),
			/const line28/,
		);
		assert.equal(await canvas.getByRole("textbox").count(), 0, "Dragging code does not open a comment");
		await gutter("L70").click();
		await editor("L70").and(page.locator(":focus")).waitFor();
		await page.keyboard.type("Expanded context");
		await page.keyboard.press("Control+Enter");
		await preview("L70", "Expanded context").waitFor();
	}
	async function splitComments() {
		await gutter("Before L30").click();
		await editor("Before L30").fill(`Original value: ${"long-token".repeat(10)}`);
		await gutter("L30").click();
		assert.equal(await editor("L30").inputValue(), typed);
		const before = await editor("Before L30").boundingBox();
		const after = await editor("L30").boundingBox();
		assert.ok(before && after && before.x + before.width <= after.x, "Each editor occupies its own split column");
		await commentLayout("split-editors", "Before L30", ["Before L31", "L31"]);
		await editor("Before L30").press("Control+Enter");
		await editor("L30").press("Control+Enter");
		await preview("Before L30", "Original value").waitFor();
		await preview("L30", "Keep this").waitFor();
		await commentLayout("split-previews", "L30", ["Before L31", "L31"]);

		// Immediately after the insertion, base 101 is displayed as 102 in Unified.
		await gutter("Before L101").click();
		await editor("Before L101").fill("Offset context");
		await commentLayout("split-single", "Before L101", ["Before L102", "L103"]);
		await editor("Before L101").press("Control+Enter");
		await gutter("Before L130").click();
		await editor("Before L130").fill("Trailing gap");
		await editor("Before L130").press("Control+Enter");
		await mode("Unified");
		await canvas.locator("[data-unified]").waitFor();
		await preview("Before L101", "Offset context").click();
		await editor("Before L101").and(page.locator(":focus")).waitFor();
		await page.keyboard.press("Escape");
		await focusedGutter("L102");
		// Retain the explicit base side but make Unified the last editing mode.
		await preview("Before L130", "Trailing gap").click();
		await editor("Before L130").fill("Check trailing gap");
		await editor("Before L130").press("Control+Enter");
		await focusedGutter("L131");
		await mode("Split");
		await canvas.locator("[data-deletions]").waitFor();
	}
	const planPath = "app/ChunkPlan.md";
	const views = page.getByRole("navigation", { name: "Workspace views", exact: true });
	const review = views.getByRole("button", { name: /^Review\b/ });
	const dialog = page.getByRole("dialog", { name: "Review draft", exact: true });
	const jump = (location: string) =>
		dialog.getByRole("button", {
			name: new RegExp(`^Jump to (?=.*app/diff-context\\.ts).*(?<!Before )\\b${location}\\b`),
		});
	async function navigate(query: URLSearchParams) {
		// A document navigation must not abort unrelated workspace/catalog reads in the shared consumer page.
		await Promise.all(
			(await page.requests())
				.filter((request) => request.timing().responseEnd < 0)
				.map(async (request) => (await request.response())?.finished()),
		);
		await page.goto(query.size ? `${address}/?${query}` : address);
	}
	async function jumpToGap(location: string, displayed: string, marker: string, note: string) {
		assert.equal(await code().filter({ hasText: marker }).count(), 0, `${location} is initially omitted`);
		await review.click();
		await jump(location).click();
		await dialog.waitFor({ state: "hidden" });
		await canvas.locator("[data-unified]").waitFor();
		await preview(location, note).and(page.locator(":focus")).waitFor();
		const pane = page.getByTestId("selection-scroll");
		assert.ok(await pane.evaluate((node) => node.scrollTop > 0), `${location} scrolls the selection pane`);
		const bounds = await pane.boundingBox();
		const row = await code().filter({ hasText: marker }).boundingBox();
		const number = await gutter(displayed).boundingBox();
		assert.ok(
			bounds &&
				row &&
				number &&
				Math.abs(row.y - number.y) < 1 &&
				row.y >= bounds.y &&
				row.y + row.height <= bounds.y + bounds.height,
			`${location} lands on visible ${displayed}`,
		);
	}
	async function reviewTrigger(narrow = false) {
		await review.filter({ hasText: "8" }).waitFor();
		await views.evaluate((nav) => {
			nav.scrollLeft = 0;
		});
		const bar = await views.boundingBox();
		const button = await review.boundingBox();
		assert.ok(
			bar &&
				button &&
				button.x >= bar.x &&
				button.x + button.width <= bar.x + bar.width + 1 &&
				bar.x + bar.width - button.x - button.width < 32,
			"Review and count stay at the right edge",
		);
		if (narrow) {
			assert.ok(
				await views.evaluate((nav) => {
					nav.scrollLeft = (nav.scrollWidth - nav.clientWidth) / 2;
					return nav.scrollLeft > 0;
				}),
				"Narrow view bar actually scrolls",
			);
			assert.equal((await review.boundingBox())?.x, button.x, "Review stays pinned while scrolling");
		}
	}
	async function reviewLayout() {
		const desktop = page.viewportSize();
		assert.ok(desktop);
		for (const width of [desktop.width, 360]) {
			await page.setViewportSize({ ...desktop, width });
			await reviewTrigger();
			await review.click();
			const stale = dialog.getByText(/Source changed/).first();
			await stale.waitFor();
			await dialog.getByRole("textbox", { name: "Overall instruction" }).fill("Review these changes together.");
			const copy = dialog.getByRole("button", { name: "Copy review", exact: true });
			await copy.click({ trial: true });
			assert.ok(
				await dialog.evaluate((node) => {
					const rect = node.getBoundingClientRect();
					const view = node.ownerDocument.defaultView;
					return (
						rect.left >= 0 &&
						rect.right <= view.innerWidth &&
						rect.top >= 0 &&
						rect.bottom <= view.innerHeight &&
						node.scrollWidth <= node.clientWidth + 1 &&
						Array.from<typeof node>(node.querySelectorAll("*")).every((item) => {
							if (item.scrollHeight <= item.clientHeight) return true;
							return item.scrollWidth <= item.clientWidth + 1;
						})
					);
				}),
				`Review dialog and scrollable body fit at ${width}px`,
			);
			if (width === 360) {
				await copy.click();
				await dialog.getByText(/copied/i).waitFor();
				const packet = await copy.evaluate((node) => node.ownerDocument.defaultView.navigator.clipboard.readText());
				assert.match(packet, /^Review · .+\n\nReview these changes together\.\n\n/);
				assert.deepEqual(packet.split("\n\n").slice(2), [
					`1. app/diff-context.ts:30 (Working Changes)\n> export const line30 = 300;\n${typed}`,
					"2. app/diff-context.ts:70 (Working Changes)\n> export const line70 = 70;\nExpanded context",
					`3. app/diff-context.ts (Before L30 · Working Changes)\n> export const line30 = 30;\nOriginal value: ${"long-token".repeat(10)}`,
					"4. app/diff-context.ts (Before L101 · Working Changes)\n> export const line101 = 101;\nOffset context",
					"5. app/diff-context.ts (Before L130 · Working Changes)\n> export const line130 = 130;\nCheck trailing gap",
					"6. app/diff-rename-edited.txt (Before L2, renamed to other/diff-renamed-edited.txt · Working Changes)\n> second rename line\nCheck rename",
					`7. app/diff-delete.txt (Before L1 · Working Changes)\n> deleted text\n${typed}`,
					`8. app/proposed.ts:1 (Synthetic ChunkPlan · ${planPath})\n>   - Proposed change\nCheck proposal`,
				]);
			}
			await page.keyboard.press("Escape");
			await dialog.waitFor({ state: "hidden" });
		}
		// Compact labels can all fit at 360px. Exercise sticky placement below their intrinsic width.
		await page.setViewportSize({ ...desktop, width: 280 });
		await reviewTrigger(true);
		await page.setViewportSize(desktop);
		await review.click();
		await jump("L30").click();
		await page.getByText(/Could not jump/).waitFor();
		await text("line30 = 301");
		assert.equal(await preview("L30", "Keep this").count(), 0, "Stale comment is not attached to replacement text");
	}
	async function sendExpandedReview(path: string) {
		const desktop = page.viewportSize();
		assert.ok(desktop);
		const delivery = await holdReviewDelivery(page);
		try {
			await navigate(new URLSearchParams({ path }));
			await text("line30 = 300");
			await jumpToGap("L70", "L70", "line70 = 70;", "Expanded context");
			await preview("L70", "Expanded context").click();
			const field = editor("L70");
			await field.and(page.locator(":focus")).waitFor();
			const before = await workingGeometry(page);
			await review.click();
			const picker = dialog.getByRole("combobox", { name: "Recipient" });
			const copy = dialog.getByRole("button", { name: "Copy review", exact: true });
			const send = dialog.getByRole("button", { name: "Send review", exact: true });
			for (const width of [desktop.width, 360]) {
				await page.setViewportSize({ ...desktop, width });
				await send.click({ trial: true });
				assert.deepEqual(await picker.locator("option").allTextContents(), [
					"Code review (t1) · Pi · Working",
					"Code review (t2) · Pi · Working",
				]);
				const [box, recipient, clipboard, submit] = await Promise.all([
					dialog.boundingBox(),
					picker.boundingBox(),
					copy.boundingBox(),
					send.boundingBox(),
				]);
				assert.ok(box && recipient && clipboard && submit);
				assert.ok(box.x >= 0 && box.x + box.width <= width);
				for (const control of [recipient, clipboard, submit]) {
					assert.ok(control.x >= box.x && control.x + control.width <= box.x + box.width);
					assert.ok(control.y >= box.y && control.y + control.height <= box.y + box.height + 1);
				}
				assert.ok(clipboard.x + clipboard.width <= submit.x && Math.abs(clipboard.y - submit.y) < 1);
				assert.ok(
					width === 360
						? recipient.y + recipient.height <= clipboard.y
						: recipient.x + recipient.width <= clipboard.x && Math.abs(recipient.y - clipboard.y) < clipboard.height,
					`Recipient and review actions fit the footer at ${width}px`,
				);
				await screenshot(`review-recipient-${width}.png`);
			}
			await page.setViewportSize(desktop);
			assert.match(await delivery.submit(), /Expanded context/);
			assert.deepEqual(await workingGeometry(page), before, "Pending notice leaves the panes fixed");
			assert.equal(await field.inputValue(), "Expanded context");
			assert.ok(await field.evaluate((node) => node.readOnly));
			assert.ok(await canvas.getByRole("button", { name: "Done", exact: true }).isDisabled());
			assert.ok(await canvas.getByRole("button", { name: "Remove", exact: true }).isDisabled());
			assert.equal(await preview("L30", "Edited in View").getAttribute("aria-disabled"), "true");
			await text("line70 = 70;");
			await delivery.accept();
			const sent = page.getByText("Sent to Reviewed changes.", { exact: true });
			await sent.waitFor();
			assert.deepEqual(await workingGeometry(page), before, "Accepted notice leaves the panes fixed");
			await text("line70 = 70;");
			assert.equal(await canvas.locator("[data-comment-target]").count(), 0);
			assert.equal(await review.innerText(), "Review");
			assert.equal(await page.evaluate((key) => localStorage.getItem(key), draftKey), null);
			const dismiss = page.getByRole("button", { name: "Dismiss review notice", exact: true });
			for (const width of [desktop.width, 360]) {
				await page.setViewportSize({ ...desktop, width });
				await screenshot(`review-sent-${width}.png`);
				for (const target of [sent, dismiss]) {
					const box = await target.boundingBox();
					assert.ok(box && box.x >= 0 && box.x + box.width <= width);
					assert.ok(box.y > desktop.height / 2 && box.y + box.height <= desktop.height);
				}
				await noOverflow(canvas, true);
			}
			const narrow = await workingGeometry(page);
			await dismiss.click();
			await sent.waitFor({ state: "hidden" });
			assert.deepEqual(await workingGeometry(page), narrow, "Dismissing the notice leaves narrow panes fixed");
		} finally {
			await delivery.dispose();
			await page.setViewportSize(desktop);
		}
	}
	async function screenshot(name: string) {
		await page.mouse.move(1, 1);
		await page.locator("body").evaluate((element) => {
			const active = element.ownerDocument.activeElement;
			if (active && "blur" in active && typeof active.blur === "function") active.blur();
		});
		for (const tooltip of await page.getByRole("tooltip").all()) await tooltip.waitFor({ state: "hidden" });
		await page.screenshot({ path: join(screenshots, name) });
	}
	async function refresh() {
		const button = page.getByRole("button", { name: "Refresh workspace", exact: true });
		await button.and(page.locator(":enabled")).waitFor();
		const path = new URL(page.url()).searchParams.get("path");
		// A briefly enabled control can precede Query's fetch notification. Wait
		// for the new observation before mutating a fixture for the next read.
		const responses = Promise.all([
			page.waitForResponse((response) => new URL(response.url()).pathname === "/api/workspace"),
			page.waitForResponse((response) => new URL(response.url()).pathname === "/api/changes/analysis"),
			page.waitForResponse((response) => {
				const url = new URL(response.url());
				return (
					url.pathname === "/api/changes/file" &&
					url.searchParams.get("path") === path &&
					url.searchParams.get("context") === "3"
				);
			}),
		]);
		const [observations] = await Promise.all([responses, button.click()]);
		for (const response of observations) {
			assert.equal(response.status(), 200);
			assert.equal(await response.finished(), null);
		}
		await button.and(page.locator(":enabled")).waitFor();
	}
	async function metadata() {
		const details = page.locator("details").filter({ has: page.getByText("Entry metadata", { exact: true }) });
		if (!(await details.evaluate((element) => element.hasAttribute("open")))) await details.locator("summary").click();
	}
	let route: ((route: Route) => Promise<void>) | undefined;
	let delayed: Route | undefined;
	try {
		const contextPath = "app/diff-context.ts";
		preserve(contextPath);
		const context = originals.get(contextPath)?.bytes.toString("utf8");
		assert.ok(context);
		write(contextPath, context.replace("line30 = 30", "line30 = 300").replace("line100 = 100", "line100 = 1000"), true);
		for (const path of ["app/diff-delete.txt", "app/diff-empty-delete.txt"]) {
			preserve(path);
			rmSync(join(workspace, path));
		}
		write("app/diff-crlf.txt", "\uFEFFnew\r\nlast\r\n", true);
		write("app/diff-eof.txt", "new\r", true);
		preserve("app/diff-mode.txt");
		chmodSync(join(workspace, "app/diff-mode.txt"), 0o755);
		for (const [oldPath, newPath] of [
			["app/diff-rename.txt", "other/diff-renamed.txt"],
			["app/diff-rename-edited.txt", "other/diff-renamed-edited.txt"],
		]) {
			assert.ok(oldPath && newPath);
			preserve(oldPath);
			renameSync(join(workspace, oldPath), join(workspace, newPath));
			renamed.set(oldPath, newPath);
		}

		run(
			"git",
			[
				"add",
				"app/diff-rename.txt",
				"other/diff-renamed.txt",
				"app/diff-rename-edited.txt",
				"other/diff-renamed-edited.txt",
			],
			workspace,
		);
		for (const path of objectFiles()) if (!originalObjects.has(path)) fixtureObjects.add(path);
		writeFileSync(
			join(workspace, "other/diff-renamed-edited.txt"),
			"first rename line\nchanged rename line\nthird rename line\n",
		);
		preserve("app/diff-link.txt");
		rmSync(join(workspace, "app/diff-link.txt"));
		symlinkSync("nonexistent-target", join(workspace, "app/diff-link.txt"));
		write("app/diff-add.ts", "export const added = true;\n");
		write("app/diff-empty-add.txt", "");
		write("app/diff-binary.dat", Buffer.from([0, 1, 2]));
		write("app/diff-encoding.txt", Buffer.from([0xff, 0xfe, 0xf0]));
		write("app/diff-too-large.txt", "x".repeat(8 * 1024 * 1024 + 1));
		write("app/diff-large.ts", Array.from({ length: 1500 }, (_, i) => `export const added${i} = ${i};\n`).join(""));
		const unusual = `app/deep/${"long-directory-".repeat(7)}/quoted " café # % ? diff.ts`;
		write(
			unusual,
			`    export const longLine = "${"word ".repeat(3000)}END_WORDS";\n    export const token = "${"T".repeat(1500)}END_TOKEN";\n`,
		);
		const before = sourceState(workspace);
		await page.addInitScript(() => {
			Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
		});
		console.log(
			`Installed selection environment: ${JSON.stringify({ node: process.version, chromium: page.context().browser()?.version(), viewport: page.viewportSize(), fixtureChanges: run("git", ["--no-optional-locks", "status", "--porcelain", "--untracked-files=all"], workspace).trim().split("\n").length, largeLines: 1500, longWords: 3000, longTokenCharacters: 1500, language: "typescript", build: "fresh packed production" })}`,
		);
		for (const [path, marker] of [
			["app/diff-add.ts", "export const added = true;"],
			["app/diff-large.ts", "added0 = 0;"],
		]) {
			assert.ok(path && marker);
			await navigate(new URLSearchParams());
			await measuredSelection(path, marker, "cold page, first sidebar file");
			for (let sample = 1; sample <= 2; sample++) {
				await selected(path === "app/diff-add.ts" ? "app/diff-large.ts" : "app/diff-add.ts");
				await text(path === "app/diff-add.ts" ? "added0 = 0;" : "export const added = true;");
				await measuredSelection(path, marker, `repeated ${sample}`);
			}
		}
		// Keep measurement workloads comparable: this tracked file becomes changed
		// only after all six sidebar timing samples have completed.
		const numbersPath = "app/diff-numbers.ts";
		preserve(numbersPath);
		const numbersOriginal = originals.get(numbersPath);
		assert.ok(numbersOriginal);
		const numberedLines = numbersOriginal.bytes.toString("utf8").split("\n");
		numberedLines[99_999] = `${"word ".repeat(60)}END_NUMBER_WORDS`;
		numberedLines[100_001] = `${"T".repeat(260)}END_NUMBER_TOKEN`;
		write(numbersPath, numberedLines.join("\n"), true);
		// The stale-context fixture below removes this extra line before wrapping checks.
		write(
			contextPath,
			context
				.replace("line30 = 30", "line30 = 300")
				.replace("line100 = 100;", "line100 = 1000;\nexport const inserted = true;"),
			true,
		);
		await navigate(new URLSearchParams({ path: contextPath }));
		assert.equal(
			await page.evaluate(() => Reflect.get(navigator, "onLine")),
			false,
			"The installed review starts while the browser reports offline",
		);
		await text("line30 = 300");
		assert.equal(await page.getByRole("button", { name: "Unified", exact: true }).getAttribute("aria-pressed"), "true");
		assert.equal(await code().filter({ hasText: "line1 = 1;" }).count(), 0);
		assert.ok(
			await diff().locator("diffs-container [data-line] span[style]").count(),
			"Local syntax tokens are rendered inside Pierre's shadow root",
		);
		await screenshot("diff-unified.png");
		await page.getByRole("button", { name: "Split", exact: true }).click();
		await diff().locator("diffs-container [data-deletions]").waitFor();
		const split = await diff()
			.locator("diffs-container [data-code] > [data-content]")
			.evaluateAll((elements) =>
				elements.map((element) => ({
					x: element.getBoundingClientRect().x,
					width: element.getBoundingClientRect().width,
				})),
			);
		assert.ok(
			split.length >= 2 && split[0] && split[1] && split[1].x > split[0].x,
			"Split mode displays adjacent side columns",
		);
		await screenshot("diff-split.png");

		// Operational failures are injected only at HTTP; the UI and Pierre renderer stay real.
		assert.equal(
			await page.getByRole("button", { name: "Load omitted context", exact: true }).count(),
			0,
			"Inline hunk separators replace the standalone context button",
		);
		await diff().locator("diffs-container [data-expand-button]").first().waitFor();
		route = async (request) => {
			const url = new URL(request.request().url());
			if (url.searchParams.get("context") === "all")
				await request.fulfill({ status: 500, body: "context fixture unavailable" });
			else await request.continue();
		};
		await page.route("**/api/changes/file?**", route);
		await diff().locator("diffs-container [data-expand-button]").first().click();
		await diff().getByRole("alert").waitFor();
		await text("line30 = 300");
		await page.unroute("**/api/changes/file?**", route);
		route = undefined;
		await page.getByRole("button", { name: "Retry context", exact: true }).click();
		// Retrying hydrates and immediately expands the originally clicked leading hunk.
		await text("line1 = 1;");
		for (
			let attempt = 0;
			attempt < 30 && (await diff().locator("diffs-container [data-expand-button]").count());
			attempt++
		)
			await diff().locator("diffs-container [data-expand-button]").first().click();
		await text("line70 = 70;");
		await text("line160 = 160;");
		await screenshot("diff-expanded.png");
		await page.getByRole("button", { name: "Unified", exact: true }).click();
		await diff().locator("diffs-container [data-unified]").waitFor();
		await text("line1 = 1;");
		await text("line70 = 70;");
		await text("line160 = 160;");
		await unifiedComments();
		await mode("Split");
		await diff().locator("diffs-container [data-deletions]").waitFor();
		await splitComments();
		await text("line160 = 160;");
		await refresh();
		await text("line30 = 300");
		assert.equal(await page.getByRole("button", { name: "Split", exact: true }).getAttribute("aria-pressed"), "true");
		assert.equal(await code().filter({ hasText: "line1 = 1;" }).count(), 0, "Refresh resets context expansion");
		await jumpToGap("L70", "L70", "line70 = 70;", "Expanded context");
		await mode("Split");
		await canvas.locator("[data-deletions]").waitFor();
		await jumpToGap("Before L130", "L131", "line130 = 130;", "Check trailing gap");
		await mode("Split");
		await selected("other/diff-renamed-edited.txt");
		await gutter("Before L2").click();
		await editor("Before L2 · app/diff-rename-edited.txt").fill("Check rename");
		await selected("app/diff-delete.txt");
		await text("deleted text");
		await mode("View");
		await page
			.getByRole("region", { name: "File view" })
			.getByText(/Deleted file/)
			.waitFor();
		await gutter("Before L1").click();
		await typeComment("Before L1");
		await commentLayout("view-deleted", "Before L1");
		const draft = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), draftKey);
		assert.partialDeepStrictEqual(
			draft.comments.find((comment: { path: string }) => comment.path === "app/diff-delete.txt"),
			{ side: "base", line: 1, quote: "deleted text", mode: "view", text: typed, editing: true },
		);
		await mode("Split");
		await text("deleted text");
		write(planPath, "# Proposal\n\n## Files\n\n- CREATE `app/proposed.ts`\n  - Proposed change\n");
		await navigate(
			new URLSearchParams({ comparison: "chunk-plan", planPath, path: "app/proposed.ts", sidebar: "hidden" }),
		);
		await text("Proposed change");
		await gutter("L1").click();
		await editor("L1").fill("Check proposal");
		await reviewTrigger();
		await navigate(new URLSearchParams({ path: contextPath }));
		await text("line30 = 300");
		writeFileSync(
			join(workspace, contextPath),
			context.replace("line30 = 30", "line30 = 301").replace("line100 = 100", "line100 = 1000"),
		);
		await diff().locator("diffs-container [data-expand-button]").first().click();
		await diff().getByRole("alert").filter({ hasText: "older observation" }).waitFor();
		assert.equal(
			await diff().locator("diffs-container [data-expand-button]").count(),
			0,
			"Incompatible observations disable inline expand controls until reload",
		);
		await text("line30 = 300");
		assert.equal(
			await code().filter({ hasText: "line30 = 301" }).count(),
			0,
			"Incompatible complete observations cannot replace the short view",
		);
		await page.getByRole("button", { name: "Reload file", exact: true }).click();
		await text("line30 = 301");
		await reviewLayout();
		await mode("Split");
		await canvas.locator("[data-deletions]").waitFor();
		rmSync(join(workspace, planPath));
		writeFileSync(
			join(workspace, contextPath),
			context.replace("line30 = 30", "line30 = 300").replace("line100 = 100", "line100 = 1000"),
		);
		await refresh();
		await text("line30 = 300");
		await mode("View");
		await preview("L70", "Expanded context").waitFor();
		await preview("L30", "Keep this").click();
		assert.equal(await editor("L30").inputValue(), typed);
		await editor("L30").fill("Edited in View");
		await page.reload();
		assert.equal(await editor("L30").inputValue(), "Edited in View");
		assert.equal(await editor("L30").evaluate((field) => field.matches(":focus")), false);
		await commentLayout("view-editor", "L30");
		await editor("L30").press("Control+Enter");
		await focusedGutter("L30");
		await preview("L30", "Edited in View").waitFor();
		await commentLayout("view-preview", "L30");
		await mode("Split");
		await preview("L30", "Edited in View").waitFor();
		await selected("app/diff-add.ts");
		await text("export const added = true;");
		route = async (request) => {
			if (new URL(request.request().url()).searchParams.get("path") === contextPath)
				await request.fulfill({ status: 500, body: "file fixture unavailable" });
			else await request.continue();
		};
		await page.route("**/api/changes/file?**", route);
		await selected(contextPath);
		await diff().getByRole("alert").filter({ hasText: "Could not load file" }).waitFor();
		await page.getByRole("button", { name: "Select app/diff-add.ts", exact: true }).waitFor();
		await page.unroute("**/api/changes/file?**", route);
		route = undefined;
		await page.getByRole("button", { name: "Retry file", exact: true }).click();
		await text("line30 = 300");
		route = async (request) => {
			if (new URL(request.request().url()).searchParams.get("context") === "all") {
				const response = await request.fetch();
				const full = (await response.json()) as Record<string, unknown>;
				delete full.patch;
				await request.fulfill({
					json: { ...full, kind: "unsupported", reason: "too_large", limitBytes: 4 * 1024 * 1024 },
				});
			} else await request.continue();
		};
		await page.route("**/api/changes/file?**", route);
		await diff().locator("diffs-container [data-expand-button]").first().click();
		await diff().getByRole("alert").filter({ hasText: "Complete context exceeds" }).waitFor();
		await text("line30 = 300");
		await page.unroute("**/api/changes/file?**", route);
		route = undefined;
		await page.getByRole("button", { name: "Retry context", exact: true }).click();
		await text("line1 = 1;");
		await selected("app/diff-add.ts");
		await text("export const added = true;");
		const lateResponse = await fetch(
			`${address}/api/changes/file?${new URLSearchParams({ path: contextPath, context: "3" })}`,
		);
		assert.equal(lateResponse.status, 200);
		const lateBody = await lateResponse.text();
		let capture: (() => void) | undefined;
		const captured = new Promise<void>((resolve) => {
			capture = resolve;
		});
		route = async (request) => {
			if (new URL(request.request().url()).searchParams.get("path") === contextPath) {
				delayed = request;
				capture?.();
			} else await request.continue();
		};
		await page.route("**/api/changes/file?**", route);
		await selected(contextPath, false);
		await captured;
		await selected("app/diff-add.ts");
		await text("export const added = true;");
		assert.ok(delayed);
		await delayed.fulfill({ status: 200, contentType: "application/json", body: lateBody });
		delayed = undefined;
		await page.unroute("**/api/changes/file?**", route);
		route = undefined;
		assert.equal(new URL(page.url()).searchParams.get("path"), "app/diff-add.ts");
		assert.equal(
			await code().filter({ hasText: "line30 = 300" }).count(),
			0,
			"A late obsolete short response cannot replace the selected file",
		);
		await text("export const added = true;");
		assert.equal(await page.getByRole("button", { name: "Split", exact: true }).getAttribute("aria-pressed"), "true");
		// Acknowledgement clears the annotations before unrelated wrapping measurements.
		await sendExpandedReview(contextPath);
		await mode("Split");
		await canvas.locator("[data-deletions]").waitFor();
		for (const path of [
			"app/diff-empty-add.txt",
			"app/diff-empty-delete.txt",
			"app/diff-mode.txt",
			"other/diff-renamed.txt",
		]) {
			await selected(path);
			await diff()
				.getByText(/^Metadata-only change/)
				.first()
				.waitFor();
			assert.equal(
				await diff().locator("diffs-container").count(),
				0,
				"Metadata-only observations do not invent a text diff",
			);
		}
		await metadata();
		await page.getByText("Renamed from app/diff-rename.txt", { exact: false }).first().waitFor();
		await selected("other/diff-renamed-edited.txt");
		await text("changed rename line");
		await metadata();
		await page
			.getByRole("region", { name: "Selected entry metadata" })
			.getByText(/fixture-app/)
			.waitFor();
		await page
			.getByRole("region", { name: "Selected entry metadata" })
			.getByText(/fixture-other/)
			.waitFor();
		await selected("app/diff-link.txt");
		await text("nonexistent-target");
		await selected("app/transition");
		await page.getByRole("region", { name: "Matching subtree summary" }).waitFor();
		await text("original file");
		for (const [path, reason] of [
			["app/diff-binary.dat", /^Binary file/],
			["app/diff-encoding.txt", /^This patch uses an unsupported text encoding/],
			["app/diff-too-large.txt", /^This patch exceeds/],
		]) {
			assert.ok(path && reason);
			await selected(String(path));
			await diff()
				.getByText(reason as RegExp)
				.first()
				.waitFor();
			assert.equal(await diff().locator("diffs-container").count(), 0);
		}
		await selected("app/diff-crlf.txt");
		await text("new");
		await selected("app/diff-eof.txt");
		await text("new");
		await selected("app/diff-large.ts");
		await text("added1499");
		await page.getByRole("button", { name: "Unified", exact: true }).click();
		await diff().locator("diffs-container [data-unified]").waitFor();
		await text("added1499");
		const pane = page.getByTestId("selection-scroll");
		await pane.evaluate((element) => {
			element.scrollTop = element.scrollHeight;
		});
		assert.ok(await pane.evaluate((element) => element.scrollTop > 0), "Large diffs scroll in the selected pane");
		assert.equal(await page.locator("html").evaluate((element) => element.scrollTop), 0);
		await screenshot("diff-large.png");
		await selected(unusual);
		await text("END_TOKEN");
		const markers = ["END_WORDS", "END_TOKEN"];
		for (const width of [1100, 360]) {
			await page.setViewportSize({ width, height: 800 });
			for (const mode of ["Unified", "Split"]) {
				await page.getByRole("button", { name: mode, exact: true }).click();
				await text("END_TOKEN");
				await wrapping(diff().locator("diffs-container"), markers, true);
			}
		}
		await pane.evaluate((element) => {
			element.scrollTop = 0;
		});
		await screenshot("diff-long-path-narrow.png");
		await wrapping(diff().locator("diffs-container"), markers, true);
		await pane.evaluate((element) => {
			element.scrollTop = element.scrollHeight;
		});
		await screenshot("diff-long-token-end-narrow.png");
		await page.setViewportSize({ width: 1100, height: 800 });
		// A tracked modification retains both split columns; added files alone
		// may occupy a single full-width column in Pierre.
		const contextBeforeWrapping = readFileSync(join(workspace, contextPath));
		writeFileSync(
			join(workspace, contextPath),
			context
				.replace("line30 = 30", `line30 = "${"word ".repeat(60)}END_WORDS"`)
				.replace("line100 = 100", `line100 = "${"T".repeat(260)}END_TOKEN"`),
		);
		await selected(contextPath);
		await text("END_TOKEN");
		for (const mode of ["Unified", "Split"]) {
			await page.getByRole("button", { name: mode, exact: true }).click();
			await text("END_TOKEN");
			if (mode === "Split")
				assert.equal(
					await diff().locator("diffs-container [data-code]").count(),
					2,
					"Wrapping exercises both split columns",
				);
			await wrapping(diff().locator("diffs-container"), markers, true);
			await pane.evaluate((element) => {
				element.scrollTop = 0;
			});
			await screenshot(`diff-long-${mode.toLowerCase()}.png`);
		}
		const separator = page.getByRole("separator", { name: "Resize changes sidebar" });
		const savedWidth = Number(await separator.getAttribute("aria-valuenow"));
		await separator.focus();
		await separator.press("ArrowRight");
		const resizedWidth = Number(await separator.getAttribute("aria-valuenow"));
		assert.ok(resizedWidth > savedWidth);
		assert.equal(await page.evaluate(() => localStorage.getItem("forge-sidebar-width")), String(resizedWidth));
		for (const mode of ["Unified", "Split"]) {
			await page.getByRole("button", { name: mode, exact: true }).click();
			await text("END_TOKEN");
			if (mode === "Split")
				assert.equal(
					await diff().locator("diffs-container [data-code]").count(),
					2,
					"Wrapping exercises both split columns",
				);
			await wrapping(diff().locator("diffs-container"), markers, true);
		}
		await page.reload();
		await text("END_TOKEN");
		assert.equal(
			Number(await separator.getAttribute("aria-valuenow")),
			resizedWidth,
			"Wrapped view restores resized sidebar",
		);
		await page.setViewportSize({ width: 360, height: 740 });
		for (const mode of ["Unified", "Split"]) {
			await page.getByRole("button", { name: mode, exact: true }).click();
			await text("END_TOKEN");
			if (mode === "Split")
				assert.equal(
					await diff().locator("diffs-container [data-code]").count(),
					2,
					"Wrapping exercises both split columns",
				);
			await wrapping(diff().locator("diffs-container"), markers, true);
			await pane.evaluate((element) => {
				element.scrollTop = 0;
			});
			await screenshot(`diff-long-narrow-${mode.toLowerCase()}.png`);
		}
		await selected(numbersPath);
		await text("END_NUMBER_TOKEN");
		for (const mode of ["Unified", "Split"]) {
			await page.getByRole("button", { name: mode, exact: true }).click();
			await text("END_NUMBER_TOKEN");
			if (mode === "Split") assert.equal(await diff().locator("diffs-container [data-code]").count(), 2);
			const numbered = await wrapping(
				diff().locator("diffs-container"),
				["END_NUMBER_WORDS", "END_NUMBER_TOKEN"],
				true,
			);
			assert.deepEqual(
				numbered.map((line) => line.gutterNumber),
				["100000", "100002"],
				"Six-digit numbers remain attached to their actual wrapped rows",
			);
			await screenshot(`diff-six-digit-narrow-${mode.toLowerCase()}-end.png`);
			await pane.evaluate((element) => {
				element.scrollTop = 0;
			});
			await screenshot(`diff-six-digit-narrow-${mode.toLowerCase()}.png`);
		}
		await page.setViewportSize({ width: 1100, height: 800 });
		await separator.focus();
		await separator.press("ArrowLeft");
		assert.equal(Number(await separator.getAttribute("aria-valuenow")), savedWidth);

		writeFileSync(join(workspace, contextPath), contextBeforeWrapping);
		writeFileSync(join(workspace, numbersPath), numbersOriginal.bytes);

		// A separate real page isolates this explicitly expected parser report from
		// the ordinary consumer's strict unexpected-console-error assertion.
		const browser = page.context().browser();
		assert.ok(browser);
		const fallbackPage = await browser.newPage({ viewport: page.viewportSize() });
		const fallbackErrors: string[] = [];
		const fallbackReports: string[] = [];
		fallbackPage.on("pageerror", (error) => fallbackErrors.push(error.message));
		fallbackPage.on("request", onRequest);
		fallbackPage.on("console", (message) => {
			if (message.type() === "error") fallbackReports.push(message.text());
		});
		const malformed = `not a valid patch\n    ${"word ".repeat(3000)}END_WORDS\n    ${"T".repeat(1500)}END_TOKEN\n`;
		try {
			await fallbackPage.route("**/api/changes/file?**", async (request) => {
				const response = await request.fetch();
				const body = await response.json();
				await request.fulfill({ json: { ...body, patch: malformed } });
			});
			await fallbackPage.goto(`${address}/?path=${encodeURIComponent(unusual)}`);
			await fallbackPage.getByRole("button", { name: "Show plain patch", exact: true }).click();
			const plain = fallbackPage.getByRole("region", { name: "Plain text patch", exact: true }).locator("pre");
			assert.equal(await plain.textContent(), malformed, "Literal fallback preserves indentation and newlines");
			for (const width of [1100, 360]) {
				await fallbackPage.setViewportSize({ width, height: 800 });
				await wrapping(plain, markers, false);
				assert.ok(
					await fallbackPage
						.getByTestId("selection-scroll")
						.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
				);
				await fallbackPage.screenshot({ path: join(screenshots, `diff-fallback-${width}-end.png`) });
				await fallbackPage.getByTestId("selection-scroll").evaluate((element) => {
					element.scrollTop = 0;
				});
				await fallbackPage.screenshot({ path: join(screenshots, `diff-fallback-${width}.png`) });
			}
			await fallbackPage.unroute("**/api/changes/file?**");
			await fallbackPage.getByRole("button", { name: "Reload file", exact: true }).click();
			await fallbackPage.locator("diffs-container [data-line]").filter({ hasText: "END_TOKEN" }).waitFor();
			assert.equal(
				await fallbackPage.getByRole("alert").count(),
				0,
				"Reload recovers real parser failure after injected fault clears",
			);
			assert.deepEqual(fallbackErrors, []);
			assert.equal(fallbackReports.length, 1, "Injected parser failure reports once");
			assert.match(fallbackReports[0] ?? "", /Unexpected Forge failure/);
		} finally {
			await fallbackPage.close();
		}

		assert.deepEqual(sourceState(workspace), before, "UI diff reads preserve source, index, refs and object contents");
		assert.deepEqual(errors, []);
		assert.deepEqual(external, []);
		console.log(
			`Installed Chromium Pierre: unified/split highlighting, inline draft editing, grouped clipboard review, omitted-context jumps, stale-source notice, responsive recipient picker, deferred send with locked expanded context and floating acknowledgement, selection, gutter focus, raw View and reload, complete-context expansion/retry, Refresh, metadata/empty/mode/rename/type transitions, unsupported responses, CRLF/EOF, measured sidebar selections, substantial diff, wrapped words/tokens in unified/split ordinary/narrow/resized panes, first-line/six-digit gutters, injected long plain-patch fallback/Reload and narrow long paths passed. Screenshots: ${screenshots}`,
		);
	} finally {
		if (delayed) await delayed.abort().catch(() => {});
		if (route) await page.unroute("**/api/changes/file?**", route);
		for (const [oldPath, newPath] of renamed) {
			rmSync(join(workspace, newPath), { force: true });
			const original = originals.get(oldPath);
			assert.ok(original);
			writeFileSync(join(workspace, oldPath), original.bytes);
		}
		for (const path of created) rmSync(join(workspace, path), { force: true });
		for (const [path, original] of originals) {
			rmSync(join(workspace, path), { force: true });
			writeFileSync(join(workspace, path), original.bytes);
			chmodSync(join(workspace, path), original.mode);
		}
		writeFileSync(join(workspace, ".git/index"), index);
		for (const path of fixtureObjects) rmSync(path, { force: true });
		page.off("pageerror", onError);
		page.off("request", onRequest);
		await page.evaluate((key) => localStorage.removeItem(key), draftKey);
	}
}
