// @vitest-environment jsdom
import type { AnalysisWireNode, WorkspaceAnalysis, WorkspaceIdentity } from "@forge/api-contract";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestSuiteLifecycle } from "@zdreamer/forge-ts-react-frontend/testing";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import App from "../App";
import { fileContentHandler, fileHandler, reviewContextHandlers } from "../Lib/Testing/Testing";

vi.mock(
	"../Components/WorkspaceShell/Components/ChangesReview/Components/SelectionViewer/Components/FileDiff/Internal/pierreRenderer",
	async () => (await import("../Lib/Testing/Testing")).rendererBoundary(),
);
vi.mock("../Components/WorkspaceShell/Components/MarkdownPreview/Internal/codeHighlight", async () =>
	(await import("../Lib/Testing/Testing")).codeHighlightBoundary(),
);

const suite = createTestSuiteLifecycle({
	browser: { documentAttributes: ["data-mantine-color-scheme"] },
	beforeCancel: [() => cleanup()],
	runCleanup: (finish) => act(finish),
});

const identity: WorkspaceIdentity = {
	workspace: { name: "View workspace", root: "/fixture" },
	repositories: [{ path: ".", status: "available", gitRoot: "/fixture" }],
};

function node(path: string, extra: Partial<AnalysisWireNode> = {}): AnalysisWireNode {
	return {
		path,
		children: [],
		classification: { value: "code" },
		effectiveEmphasis: { value: "normal" },
		signals: [],
		signalCounts: { notice: 0, warning: 0 },
		rawTotals: { added: 0, removed: 0 },
		attentionTotals: { added: 0, removed: 0 },
		...extra,
	};
}

const sampleMarkdown = `---
title: Review Guide
owner: forge-ui
---

# Architecture Overview

See [App code](../src/app.ts) and [Docs](https://example.com/docs).

![Relative](image.png) ![Local](http://localhost/api/changes/file) ![External](https://example.com/file.png)

> [!NOTE]
> Read-only preview stays safe <script>alert("xss")</script>.

| Feature | Status |
| --- | --- |
| View | Ready |

- [x] Rendered preview
- [ ] Editable mode

\`\`\`ts
export const ready = true;
\`\`\`
`;

function fixture(): WorkspaceAnalysis {
	return {
		root: ".",
		codebases: {},
		handlers: {},
		guidance: { workspace: [], codebases: {} },
		nodes: {
			".": node(".", { children: ["docs", "src"] }),
			docs: node("docs", { children: ["docs/guide.md", "docs/deleted.md", "docs/renamed.md"] }),
			src: node("src", { children: ["src/app.ts", "src/image.bin"] }),
			"docs/guide.md": node("docs/guide.md", {
				kind: "modified",
				repo: ".",
				classification: { value: "docs" },
				statistics: { added: 4, removed: 1, binary: false },
				markdownBytes: { base: 2048, current: 2560 },
				base: { path: "docs/guide.md", kind: "file", repository: "." },
				current: { path: "docs/guide.md", kind: "file", repository: "." },
			}),
			"docs/deleted.md": node("docs/deleted.md", {
				kind: "deleted",
				repo: ".",
				classification: { value: "docs" },
				statistics: { added: 0, removed: 3, binary: false },
				markdownBytes: { base: 1024, current: null },
				base: { path: "docs/deleted.md", kind: "file", repository: "." },
			}),
			"docs/renamed.md": node("docs/renamed.md", {
				kind: "renamed",
				from: "docs/old.md",
				renameContentChanged: false,
				repo: ".",
				classification: { value: "docs" },
				statistics: { added: 0, removed: 0, binary: false },
				markdownBytes: { base: 512, current: 512 },
				base: { path: "docs/old.md", kind: "file", repository: "." },
				current: { path: "docs/renamed.md", kind: "file", repository: "." },
			}),
			"src/app.ts": node("src/app.ts", {
				kind: "modified",
				repo: ".",
				statistics: { added: 2, removed: 1, binary: false },
				base: { path: "src/app.ts", kind: "file", repository: "." },
				current: { path: "src/app.ts", kind: "file", repository: "." },
			}),
			"src/image.bin": node("src/image.bin", {
				kind: "added",
				repo: ".",
				classification: { value: "assets" },
				statistics: { added: 0, removed: 0, binary: true },
				current: { path: "src/image.bin", kind: "file", repository: "." },
			}),
		},
	};
}

function serve(analysis = fixture()) {
	const contents: Record<string, string> = {
		"docs/guide.md": sampleMarkdown,
		"docs/deleted.md": "# Gone\n\nOld baseline text.\n",
		"docs/renamed.md": "# Renamed\n\nPure rename body.\n",
		"src/app.ts": "export const answer = 42;\n",
	};
	return suite.createHttpScenario(
		...reviewContextHandlers(),
		fileHandler(analysis),
		fileContentHandler(analysis, contents),
		http.get("http://localhost/api/issues/choices", () =>
			Response.json({ status: "available", plansDirectory: "plans/dev", entries: [] }),
		),
		http.get("http://localhost/api/workspace", () => Response.json(identity)),
		http.get("http://localhost/api/changes/analysis", () => Response.json(analysis)),
	);
}

function start(path?: string) {
	window.history.replaceState({}, "", path ? `/?${new URLSearchParams({ path })}` : "/");
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	return userEvent.setup();
}

it("renders Markdown safely and remembers file and Markdown modes across selections and workspace resume", async () => {
	serve();
	const user = start("docs/guide.md");

	// Default is Unified diff; 3-segment switch is present.
	await screen.findByLabelText("Rendered diff text");
	const modeGroup = screen.getByRole("group", { name: "File view mode" });
	expect(within(modeGroup).getByRole("button", { name: "Unified", pressed: true })).toBeInTheDocument();
	expect(within(modeGroup).getByRole("button", { name: "Split", pressed: false })).toBeInTheDocument();
	expect(within(modeGroup).getByRole("button", { name: "View", pressed: false })).toBeInTheDocument();

	// Switch to View -> Markdown defaults to Rendered preview.
	await user.click(within(modeGroup).getByRole("button", { name: "View" }));
	const preview = await screen.findByRole("article", { name: "Rendered Markdown" });
	expect(within(preview).getByRole("region", { name: "Document frontmatter" })).toHaveTextContent("Review Guide");
	expect(within(preview).getByRole("heading", { name: "Architecture Overview" })).toBeInTheDocument();
	expect(within(preview).getByRole("table")).toHaveTextContent("Ready");
	expect(within(preview).getByText("NOTE")).toBeInTheDocument();
	expect(within(preview).getByText("export const ready = true;")).toBeInTheDocument();
	expect(preview.querySelector("script")).toBeNull();
	expect(preview).toHaveTextContent("Relative Local");
	expect(within(preview).getByRole("img")).toHaveAttribute("src", "https://example.com/file.png");

	// External link opens in new tab safely; task checkboxes are disabled.
	const externalLink = within(preview).getByRole("link", { name: "Docs" });
	expect(externalLink).toHaveAttribute("target", "_blank");
	expect(externalLink).toHaveAttribute("rel", "noopener noreferrer");
	for (const box of within(preview).getAllByRole("checkbox")) {
		expect(box).toBeDisabled();
	}

	// Relative workspace link navigates to src/app.ts while retaining View mode.
	within(preview).getByRole("link", { name: "App code" }).focus();
	await user.keyboard("{Enter}");
	const codeFile = await screen.findByLabelText("Rendered file text");
	expect(codeFile).toHaveTextContent("export const answer = 42;");
	expect(within(modeGroup).getByRole("button", { name: "View", pressed: true })).toBeInTheDocument();

	// Metadata-only rename is viewable in View mode (defaults to Rendered for .md).
	await user.click(screen.getByRole("button", { name: "Select docs/renamed.md" }));
	expect(await screen.findByRole("heading", { name: "Renamed" })).toBeInTheDocument();
	expect(screen.getByText("Pure rename body.")).toBeInTheDocument();

	// Switch Markdown sub-mode to raw Markdown and verify persistence across Markdown files.
	const mdToggle = screen.getByRole("group", { name: "Markdown view" });
	await user.click(within(mdToggle).getByRole("button", { name: "Markdown" }));
	expect(await screen.findByLabelText("Rendered file text")).toHaveTextContent("# Renamed");

	// Deleted file in View mode shows baseline notice and retains raw Markdown sub-mode.
	await user.click(screen.getByRole("button", { name: "Select docs/deleted.md" }));
	expect(await screen.findByText("Deleted file — showing baseline content.")).toBeInTheDocument();
	expect(await screen.findByLabelText("Rendered file text")).toHaveTextContent("Old baseline text.");

	// Returning from another server starts a fresh app at the workspace resume URL.
	cleanup();
	window.history.replaceState({}, "", "/?resume=1");
	render(<App queryClient={suite.createQueryClient()} env="test" />);
	expect(await screen.findByLabelText("Rendered file text")).toHaveTextContent("# Gone");
	expect(screen.getByRole("button", { name: "View", pressed: true })).toBeVisible();
	expect(screen.getByRole("button", { name: "Markdown", pressed: true })).toBeVisible();

	// Binary file retains explicit non-text explanation in View mode.
	await user.click(screen.getByRole("button", { name: "Select src/image.bin" }));
	expect(await screen.findByText("Binary file. A text view is unavailable.")).toBeInTheDocument();
});

it("copies the selected file, folder, or root path on Shift+Backquote across EN and RU layouts and suppresses in dialogs or inputs", async () => {
	serve();
	const user = start("docs/guide.md");
	const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
	await screen.findByLabelText("Rendered diff text");

	const shortcut = { key: "~", code: "Backquote", shiftKey: true };
	fireEvent.keyDown(window, { key: "`", code: "Backquote", ctrlKey: true });
	fireEvent.keyDown(window, { ...shortcut, ctrlKey: true });
	expect(copy).not.toHaveBeenCalled();
	fireEvent.keyDown(window, shortcut);
	await waitFor(() => expect(copy).toHaveBeenLastCalledWith("docs/guide.md"));

	// The physical key stays the same on the Russian layout.
	await user.click(screen.getByRole("button", { name: "Select docs" }));
	fireEvent.keyDown(window, { ...shortcut, key: "Ё" });
	await waitFor(() => expect(copy).toHaveBeenLastCalledWith("docs"));

	// Workspace root copies ".".
	await user.click(screen.getByRole("button", { name: "Select ." }));
	fireEvent.keyDown(window, shortcut);
	await waitFor(() => expect(copy).toHaveBeenLastCalledWith("."));

	// Nothing selected does nothing.
	await user.click(screen.getByRole("button", { name: "Select ." }));
	copy.mockClear();
	fireEvent.keyDown(window, shortcut);
	expect(copy).not.toHaveBeenCalled();

	// Re-select file, open CurrentIssue modal dialog -> shortcut must be ignored.
	await user.click(screen.getByRole("button", { name: "Select src/app.ts" }));
	await screen.findByLabelText("Rendered diff text");
	await user.click(screen.getByRole("button", { name: /Switch current issue/ }));
	await screen.findByRole("dialog");
	fireEvent.keyDown(window, shortcut);
	expect(copy).not.toHaveBeenCalled();
	await user.click(screen.getByRole("button", { name: "Cancel" }));

	// The shortcut must not intercept typing.
	const input = document.createElement("input");
	document.body.append(input);
	try {
		input.focus();
		fireEvent.keyDown(input, shortcut);
		expect(copy).not.toHaveBeenCalled();
	} finally {
		input.remove();
	}

	await user.hover(screen.getByRole("button", { name: "Keyboard help" }));
	expect(await screen.findByText("Shift + `")).toBeVisible();
	expect(await screen.findByText("Copy selected file or folder path")).toBeInTheDocument();
});

it("refreshes active View mode content on workspace Refresh and reports clipboard failure", async () => {
	const analysis = fixture();
	let version = 1;
	suite.createHttpScenario(
		...reviewContextHandlers(),
		http.get("http://localhost/api/issues/current/documents", () =>
			Response.json({ status: "none", issue: null, documents: null, stale: false }),
		),
		fileHandler(analysis),
		http.get("http://localhost/api/workspace", () => Response.json(identity)),
		http.get("http://localhost/api/changes/analysis", () => Response.json(analysis)),
		http.get("http://localhost/api/changes/file/content", () =>
			Response.json({
				kind: "text",
				side: "current",
				content: `export const version = ${version};\n`,
				path: "src/app.ts",
				repo: ".",
				baseline: { kind: "commit", oid: "fixture-baseline" },
				changeKind: "modified",
				base: { path: "src/app.ts", kind: "file", mode: "100644", present: true },
				current: { path: "src/app.ts", kind: "file", mode: "100644", present: true },
				statistics: { added: 2, removed: 1, binary: false },
				codebases: {},
			}),
		),
	);
	const user = start("src/app.ts");
	await screen.findByLabelText("Rendered diff text");
	await user.click(screen.getByRole("button", { name: "View" }));
	expect(await screen.findByLabelText("Rendered file text")).toHaveTextContent("export const version = 1;");

	version = 2;
	await user.click(screen.getByRole("button", { name: "Refresh workspace" }));
	await waitFor(() =>
		expect(screen.getByLabelText("Rendered file text")).toHaveTextContent("export const version = 2;"),
	);

	const copy = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
	fireEvent.keyDown(window, { key: "~", code: "Backquote", shiftKey: true });
	expect(await screen.findByRole("alert")).toHaveTextContent("Could not copy path.");
	await user.click(screen.getByRole("button", { name: "Docs", pressed: true }));
	const pending = suite.defer<void>({ label: "path copy", unfinished: { type: "resolve", value: undefined } });
	copy.mockReturnValueOnce(pending.promise);
	fireEvent.keyDown(window, { code: "Backquote", shiftKey: true });
	expect(copy).toHaveBeenCalledTimes(2);
	await user.click(screen.getByRole("button", { name: "Issue" }));
	await screen.findByText(/Choose an issue in the workspace header/);
	await act(async () => pending.reject(new Error("denied")));
	expect(screen.queryByText(/Could not copy path/)).toBeNull();
	fireEvent.keyDown(window, { code: "Backquote", shiftKey: true });
	expect(copy).toHaveBeenCalledTimes(2);
	history.back();
	await screen.findByLabelText("Rendered file text");
	expect(screen.getByRole("button", { name: "Docs", pressed: false })).toBeVisible();
	expect(screen.queryByText(/Could not copy path/)).toBeNull();
});
