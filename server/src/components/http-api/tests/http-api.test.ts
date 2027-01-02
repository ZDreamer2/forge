import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkspaceAnalysis } from "../../api-contract/index.ts";
import {
	type ComparisonDiagnostic,
	type ComparisonSelection,
	ComparisonUnavailableError,
	InvalidComparisonSelectionError,
	SourceForbiddenError,
} from "../../comparison/index.ts";
import { type AnalysisRunOptions, createTreeAnalyzer } from "../../tree-analysis/index.ts";
import { createWorkspaceTree } from "../../workspace-tree/index.ts";
import { createWorkspaceRoutes, type WorkspaceRouteDeps } from "../index.ts";
import { workspaceFileDiff } from "../internal/file-wire.ts";
import { workspaceAnalysis, workspaceChanges } from "../internal/wire.ts";
import { withMaterialized } from "./support/materialization.ts";

function projectionOptions(): AnalysisRunOptions {
	return {
		signal: new AbortController().signal,
		synthetic: true,
		currentByteSize: async () => 0,
		byteSize: async () => assert.fail("Unexpected size probe"),
		readText: async () => assert.fail("Unexpected text read"),
	};
}

test("identity snapshots repository declarations without collecting or exposing private fields", async () => {
	const repositories = [
		{ path: "nested", status: "missing" as const, secret: "excluded" },
		{ path: ".", status: "available" as const, gitRoot: "/parent", secret: "excluded" },
	];
	const routes = createWorkspaceRoutes({
		fileRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		guidance: { workspace: [], codebases: {} },
		root: "/parent/selected",
		name: "Selected",
		repositories,
		analysis: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		analyze: createTreeAnalyzer({
			config: { workspace: { guide: "/guide", parents: [] }, guides: [], repositories: [], unavailable: [] },
			extensions: [],
		}).analyze,
		discoverComparison: async () => ({
			withMaterialized,
			materialize: async () => {
				throw new Error("Identity must not collect");
			},
			fileDiff: async () => ({ kind: "not_changed" }),
			fileContent: async () => ({ kind: "not_changed" }),
		}),
		changesRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
	});
	repositories.reverse();
	assert.deepEqual(await (await routes.request("/workspace")).json(), {
		workspace: { root: "/parent/selected", name: "Selected" },
		repositories: [
			{ path: "nested", status: "missing" },
			{ path: ".", status: "available", gitRoot: "/parent" },
		],
	});
});

test("flat projection uses present-side concrete roots, safe keys and response-local definitions", async () => {
	const root = "/selected";
	const codebases = [
		{ id: "client-guide", root: `${root}/client`, guide: `${root}/shared/guidance`, parents: [] },
		{ id: "prototype-guide", root: `${root}/__proto__`, guide: `${root}/shared/guidance`, parents: [] },
	];
	let tree = createWorkspaceTree({ root, repositories: [{ path: "." }], codebases });
	tree.insert({
		repo: ".",
		path: "__proto__/new.bin",
		from: "client/old.bin",
		kind: "renamed",
		base: { kind: "file" },
		current: { kind: "symlink" },
		statistics: { added: 0, removed: 0, binary: true },
	});
	tree.insert({ repo: ".", path: "unmatched.txt", kind: "added", current: { kind: "file" } });
	let collections = 0;
	const routes = createWorkspaceRoutes({
		fileRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		root,
		guidance: { workspace: [], codebases: {} },
		name: "Selected",
		repositories: [],
		analysis: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		analyze: createTreeAnalyzer({
			config: { workspace: { guide: "/guide", parents: [] }, guides: [], repositories: [], unavailable: [] },
			extensions: [],
		}).analyze,
		discoverComparison: async (selection, refresh) => {
			assert.deepEqual(selection, { kind: "working-changes" });
			assert.equal(refresh, true);
			return {
				withMaterialized,
				materialize: async () => {
					collections++;
					return { tree: tree, currentByteSize: async () => 0 };
				},
				fileDiff: async () => ({ kind: "not_changed" }),
				fileContent: async () => ({ kind: "not_changed" }),
			};
		},
		changesRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
	});
	assert.deepEqual(await (await routes.request("/changes")).json(), {
		codebases: {
			client: { id: "client-guide", root: "client", guidance: "shared/guidance" },
			["__proto__"]: { id: "prototype-guide", root: "__proto__", guidance: "shared/guidance" },
		},
		changes: [
			{
				repo: ".",
				path: "__proto__/new.bin",
				kind: "renamed",
				from: "client/old.bin",
				codebases: ["client", "__proto__"],
			},
			{ repo: ".", path: "unmatched.txt", kind: "added", codebases: [] },
		],
	});
	tree = createWorkspaceTree({ root, repositories: [], codebases });
	assert.deepEqual(await (await routes.request("/changes")).json(), { codebases: {}, changes: [] });
	assert.equal(collections, 2);
});

test("analysis emits finalized adjacency, owners, annotations and totals with safe data keys", async () => {
	const root = "/selected";
	const tree = createWorkspaceTree({
		root,
		repositories: [{ path: "." }],
		codebases: [{ id: "prototype-guide", root: `${root}/__proto__`, guide: `${root}/guide`, parents: [] }],
	});
	tree.insert({
		repo: ".",
		path: "__proto__/tests/a.md",
		kind: "added",
		current: { kind: "file" },
		statistics: { added: 4, removed: 2, binary: false },
		markdownBytes: { base: 400, current: 250 },
	});
	const analyzer = createTreeAnalyzer({
		config: {
			workspace: { guide: "/guide", parents: [] },
			guides: [{ id: "prototype-guide", root: `${root}/__proto__`, guide: `${root}/guide`, parents: [] }],
			repositories: [],
			unavailable: [],
		},
		extensions: [
			{
				id: "workspace",
				classifyNode: ({ node, classify }) => {
					if (node.path.endsWith("a.md")) classify("docs", "Markdown");
				},
				annotateNode: async ({ node, source }) => {
					if (node.path === ".") {
						assert.equal(
							[...node.walk()].find((descendant) => descendant.path.endsWith("a.md"))?.classification.value,
							"docs",
						);
					}
					if (node.path.endsWith("tests")) node.deemphasize("tests");
					if (node.path.endsWith("a.md")) {
						if ((await source.currentByteSize(node)) > 20480)
							node.warn("large file", undefined, { start: 0, end: 5 }, { check: "markdown-size" });
						node.restoreNormalEmphasis();
						node.notice(
							"located",
							{ side: "current", line: 2, column: 1 },
							{ start: 3, end: 12 },
							{
								check: "exception",
								acceptance: "Document the exception in the header.",
							},
						);
					}
				},
			},
		],
	});
	let calls = 0;
	const supplementalRequests: unknown[] = [];
	const routes = createWorkspaceRoutes({
		fileRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		root,
		guidance: { workspace: [], codebases: {} },
		name: "selected",
		repositories: [],
		discoverComparison: async () => ({
			withMaterialized,
			materialize: async ({ markdownBytes }) => {
				supplementalRequests.push(markdownBytes);
				return {
					tree: tree,
					currentByteSize: async () => {
						calls++;
						return 20481;
					},
				};
			},
			fileDiff: async () => ({ kind: "not_changed" }),
			fileContent: async () => ({ kind: "not_changed" }),
		}),
		changesRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		analysis: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		analyze: analyzer.analyze,
	});
	const response = await routes.request("/changes/analysis");
	assert.equal(response.status, 200);
	const result = (await response.json()) as WorkspaceAnalysis;
	assert.equal(result.root, ".");
	assert.deepEqual(result.nodes["__proto__/tests/a.md"]?.markdownBytes, { base: 400, current: 250 });
	assert.equal("markdownBytes" in (result.nodes["."] ?? {}), false);
	assert.deepEqual(result.nodes["."]?.children, ["__proto__"]);
	assert.deepEqual(result.nodes["."]?.rawTotals, { added: 4, removed: 2 });
	assert.deepEqual(result.nodes["."]?.attentionTotals, { added: 4, removed: 2 });
	assert.deepEqual(result.nodes["."]?.signalCounts, { notice: 1, warning: 1 });
	assert.equal(result.nodes["__proto__/tests"]?.effectiveEmphasis.value, "deemphasized");
	assert.equal(result.nodes["__proto__/tests/a.md"]?.emphasis?.handler, "workspace#annotateNode");
	assert.deepEqual(result.nodes["__proto__/tests/a.md"]?.signals, [
		{
			severity: "warning",
			message: "large file",
			handler: "workspace#annotateNode",
			messageEmphasis: { start: 0, end: 5 },
			check: "markdown-size",
		},
		{
			severity: "notice",
			message: "located",
			check: "exception",
			acceptance: "Document the exception in the header.",
			handler: "workspace#annotateNode",
			location: { side: "current", line: 2, column: 1 },
		},
	]);
	assert.equal(Object.getOwnPropertyDescriptor(result.codebases, "__proto__")?.value.root, "__proto__");
	assert.deepEqual(result.handlers["workspace#annotateNode"], { id: "workspace#annotateNode" });
	assert.deepEqual(result.nodes["__proto__/tests/a.md"]?.classification, {
		value: "docs",
		reason: "Markdown",
		handler: "workspace#classifyNode",
	});
	for (const path of [".", "__proto__", "__proto__/tests"])
		assert.deepEqual(result.nodes[path]?.classification, { value: "code" }, path);
	assert.deepEqual(Object.keys(result.handlers), ["workspace#classifyNode", "workspace#annotateNode"]);
	assert.deepEqual(result.handlers["workspace#classifyNode"], { id: "workspace#classifyNode" });
	assert.equal(result.codebases.empty, undefined);
	assert.equal(calls, 1);
	assert.equal((await routes.request("/changes/analysis", { method: "HEAD" })).status, 200);
	assert.deepEqual(await (await routes.request("/changes")).json(), {
		codebases: { ["__proto__"]: { id: "prototype-guide", root: "__proto__", guidance: "guide" } },
		changes: [{ repo: ".", path: "__proto__/tests/a.md", kind: "added", codebases: ["__proto__"] }],
	});
	assert.equal(calls, 2);
	assert.deepEqual(supplementalRequests, [true, true, undefined]);
});

test("file queries decode once, validate context and preserve literal names", async () => {
	const seen: unknown[][] = [];
	const routes = createWorkspaceRoutes({
		guidance: { workspace: [], codebases: {} },
		root: "/selected",
		name: "Selected",
		repositories: [],
		analysis: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		fileRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
		analyze: createTreeAnalyzer({
			config: { workspace: { guide: "/guide", parents: [] }, guides: [], repositories: [], unavailable: [] },
			extensions: [],
		}).analyze,
		discoverComparison: async () => ({
			withMaterialized,
			materialize: async () => ({
				tree: createWorkspaceTree({ root: "/selected", repositories: [], codebases: [] }),
				currentByteSize: async () => 0,
			}),
			fileDiff: async ({ path, signal, context }) => {
				assert.ok(signal instanceof AbortSignal);
				seen.push([path, context]);
				return { kind: "not_changed" };
			},
			fileContent: async ({ path, signal }) => {
				assert.ok(signal instanceof AbortSignal);
				seen.push([path, "content"]);
				return { kind: "not_changed" };
			},
		}),
		changesRequests: { run: (work) => work(new AbortController().signal, (pending) => pending) },
	});
	for (const query of [
		"",
		"path=",
		"path=a&path=b",
		"path=a&ref=HEAD",
		"path=/a",
		"path=a//b",
		"path=a/../b",
		"path=.git/config",
		"path=a%00b",
		"path=C%3A/a",
		"path=a%5Cb",
		"path=a&context=",
		"path=a&context=0",
		"path=a&context=4",
		"path=a&context=ALL",
		"path=a&context=3&context=all",
		"path=a&side=head",
	])
		assert.equal((await routes.request(`/changes/file?${query}`)).status, 400, query);
	assert.deepEqual(seen, []);
	for (const path of ["__proto__", "tab\tnewline\n雪 %2e #?.txt"]) {
		for (const context of [undefined, "3", "all"]) {
			const query = new URLSearchParams({ path, ...(context ? { context } : {}) });
			assert.equal((await routes.request(`/changes/file?${query}`)).status, 200);
			assert.deepEqual(seen.splice(0), [[path, context === "all" ? "all" : 3]]);
		}
		assert.equal((await routes.request(`/changes/file/content?${new URLSearchParams({ path })}`)).status, 200);
		assert.deepEqual(seen.splice(0), [[path, "content"]]);
	}
	assert.equal((await routes.request("/changes/file/content?path=a&context=3")).status, 400);
	assert.equal((await routes.request("/files/content?path=a&side=current")).status, 404);
	for (const method of ["POST", "OPTIONS", "DELETE"]) {
		for (const endpoint of ["/changes/file", "/changes/file/content"]) {
			const response = await routes.request(endpoint, { method });
			assert.equal(response.status, 405);
			assert.equal(response.headers.get("allow"), "GET, HEAD");
		}
	}
});

test("all projections keep root keys distinct from stable IDs, including the workspace root", async () => {
	const root = "/selected";
	const workspaceOwner = { id: "workspace-source", root, guide: `${root}/guides/root`, parents: [] };
	const nestedOwner = { id: "nested-source", root: `${root}/nested`, guide: `${root}/guides/nested`, parents: [] };
	const tree = createWorkspaceTree({ root, repositories: [{ path: "." }], codebases: [workspaceOwner, nestedOwner] });
	tree.insert({
		repo: ".",
		path: "nested/new.txt",
		from: "old.txt",
		kind: "renamed",
		base: { kind: "file" },
		current: { kind: "file" },
	});
	const definitions = {
		".": { id: "workspace-source", root: ".", guidance: "guides/root" },
		nested: { id: "nested-source", root: "nested", guidance: "guides/nested" },
	};
	const changes = workspaceChanges(root, tree);
	assert.deepEqual(changes.codebases, definitions);
	assert.deepEqual(changes.changes[0]?.codebases, [".", "nested"]);
	const analyzer = createTreeAnalyzer({
		config: {
			workspace: { guide: "/guide", parents: [] },
			guides: [workspaceOwner, nestedOwner],
			repositories: [],
			unavailable: [],
		},
		extensions: [{ id: "workspace", annotateNode: () => {} }],
	});
	const analysis = workspaceAnalysis(root, await analyzer.analyze(tree, projectionOptions()), {
		workspace: [],
		codebases: {},
	});
	assert.deepEqual(analysis.codebases, definitions);
	assert.equal(analysis.nodes["."]?.current?.codebaseRoot, ".");
	assert.equal(analysis.nodes.nested?.current?.codebaseRoot, "nested");
	assert.equal(analysis.nodes["nested/new.txt"]?.base?.codebase, ".");
	assert.equal(analysis.nodes["nested/new.txt"]?.current?.codebase, "nested");
	assert.deepEqual(analysis.handlers["workspace#annotateNode"], { id: "workspace#annotateNode" });
	for (const node of Object.values(analysis.nodes)) assert.deepEqual(node.classification, { value: "code" });
	const file = workspaceFileDiff(root, {
		kind: "metadata_only",
		path: "nested/new.txt",
		repo: ".",
		baseline: { kind: "unborn" },
		context: 3,
		changeKind: "renamed",
		from: "old.txt",
		statistics: { added: 0, removed: 0, binary: false },
		base: { path: "old.txt", kind: "file", mode: "100644", present: true, codebase: workspaceOwner },
		current: { path: "nested/new.txt", kind: "file", mode: "100644", present: true, codebase: nestedOwner },
	});
	assert.deepEqual(file.codebases, definitions);
	assert.equal(file.kind, "metadata_only");
	if (file.kind !== "metadata_only") throw new Error("Expected metadata-only rename");
	assert.equal(file.base.codebase, ".");
	assert.equal(file.current.codebase, "nested");
});

test("classification maps one canonical assignment while preserving rename sides, transitions and direct signals", async () => {
	const root = "/selected";
	const owners = [
		{ id: "old-owner", root: `${root}/old`, guide: `${root}/guides/old`, parents: [] },
		{ id: "new-owner", root: `${root}/new`, guide: `${root}/guides/new`, parents: [] },
	];
	const tree = createWorkspaceTree({ root, repositories: [{ path: "." }, { path: "new" }], codebases: owners });
	tree.insert({
		repo: ".",
		path: "new/moved.md",
		from: "old/previous.ts",
		kind: "renamed",
		base: { kind: "file" },
		current: { kind: "file" },
		statistics: { added: 2, removed: 1, binary: false },
	});
	tree.insert({
		repo: ".",
		path: "old/deleted.md",
		kind: "deleted",
		base: { kind: "file" },
		statistics: { added: 0, removed: 3, binary: false },
	});
	tree.insert({
		repo: "new",
		path: "new/tests",
		kind: "modified",
		base: { kind: "file" },
		current: { kind: "directory" },
		statistics: { added: 1, removed: 4, binary: false },
	});
	tree.insert({
		repo: "new",
		path: "new/tests/child.svg",
		kind: "added",
		current: { kind: "symlink" },
		statistics: { added: 5, removed: 0, binary: false },
	});
	const canonicalCalls: string[] = [];
	const analyzer = createTreeAnalyzer({
		config: { workspace: { guide: "/guide", parents: [] }, guides: owners, repositories: [], unavailable: [] },
		extensions: [
			{
				id: "workspace",
				classifyNode: ({ node, classify }) => {
					canonicalCalls.push(node.path);
					if (node.path.endsWith(".md")) classify("docs", "canonical extension");
					if (node.path === "new/tests") classify("tests", "directory transition");
				},
				annotateNode: ({ node }) => {
					if (node.path === "new/tests") node.warn("direct folder warning");
				},
			},
			{
				id: "codebase:new-owner",
				classifyNode: ({ node, classify }) => {
					if (node.path === "new/moved.md") classify("code", "explicit owner override");
				},
			},
		],
	});
	const result = workspaceAnalysis(root, await analyzer.analyze(tree, projectionOptions()), {
		workspace: [],
		codebases: {},
	});
	assert.equal(canonicalCalls.length, Object.keys(result.nodes).length);
	assert.equal(new Set(canonicalCalls).size, canonicalCalls.length);
	assert.equal(canonicalCalls.includes("old/previous.ts"), false);
	assert.equal(result.nodes["old/previous.ts"], undefined);
	assert.deepEqual(result.nodes["new/moved.md"]?.classification, {
		value: "code",
		reason: "explicit owner override",
		handler: "codebase:new-owner#classifyNode",
	});
	assert.equal(result.nodes["new/moved.md"]?.base?.codebase, "old");
	assert.equal(result.nodes["new/moved.md"]?.current?.codebase, "new");
	assert.deepEqual(result.nodes["old/deleted.md"]?.classification, {
		value: "docs",
		reason: "canonical extension",
		handler: "workspace#classifyNode",
	});
	assert.equal(result.nodes["old/deleted.md"]?.current, undefined);
	assert.equal(result.nodes.new?.current?.codebaseRoot, "new");
	assert.equal(result.nodes.new?.current?.repositoryRoot, "new");
	assert.deepEqual(result.nodes["new/tests"]?.classification, {
		value: "tests",
		reason: "directory transition",
		handler: "workspace#classifyNode",
	});
	assert.deepEqual(result.nodes["new/tests/child.svg"]?.classification, { value: "code" });
	assert.equal(result.nodes["new/tests/child.svg"]?.current?.kind, "symlink");
	assert.deepEqual(result.nodes["new/tests"]?.signals, [
		{ severity: "warning", message: "direct folder warning", handler: "workspace#annotateNode" },
	]);
	assert.equal(result.nodes["new/tests/child.svg"]?.signals.length, 0);
	assert.deepEqual(result.nodes["new/tests"]?.rawTotals, { added: 6, removed: 4 });
	assert.deepEqual(result.nodes["."]?.rawTotals, { added: 8, removed: 8 });
	assert.deepEqual(result.nodes["."]?.attentionTotals, { added: 8, removed: 8 });
	assert.deepEqual(result.nodes["."]?.signalCounts, { notice: 0, warning: 1 });
	for (const node of Object.values(result.nodes)) {
		if (node.classification.handler) assert.ok(result.handlers[node.classification.handler]);
		assert.equal("origin" in node.classification, false);
	}
	for (const entry of workspaceChanges(root, tree).changes) assert.equal("classification" in entry, false);
});

test("analysis wire preserves byte objects and null while light projection omits markdown byte facts", async () => {
	const root = "/selected";
	const tree = createWorkspaceTree({ root, repositories: [{ path: "." }], codebases: [] });
	const samples = [{ base: null, current: 0 }, null, undefined] as const;
	for (const [index, markdownBytes] of samples.entries()) {
		tree.insert({
			repo: ".",
			path: `${index}.md`,
			kind: "added",
			current: { kind: "file" },
			...(markdownBytes === undefined ? {} : { markdownBytes }),
		});
	}
	const analyzer = createTreeAnalyzer({
		config: { workspace: { guide: "/guide", parents: [] }, guides: [], repositories: [], unavailable: [] },
		extensions: [],
	});
	const result = workspaceAnalysis(root, await analyzer.analyze(tree, projectionOptions()), {
		workspace: [],
		codebases: {},
	});
	assert.deepEqual(result.nodes["0.md"]?.markdownBytes, { base: null, current: 0 });
	assert.equal(result.nodes["1.md"]?.markdownBytes, null);
	assert.equal("markdownBytes" in (result.nodes["2.md"] ?? {}), false);
	for (const entry of workspaceChanges(root, tree).changes) assert.equal("markdownBytes" in entry, false);
});

test("comparison query grammar is strict and preserves one-pass literal file identities", async () => {
	const { parseComparisonQuery } = await import("../internal/comparison-query.ts");
	const { parseFileQuery } = await import("../internal/file-query.ts");
	for (const query of [
		"comparison=",
		"planPath=p/ChunkPlan.md",
		"comparison=gitlab-mr",
		"comparison=chunk-plan",
		"comparison=chunk-plan&planPath=../ChunkPlan.md",
		"comparison=working-changes&planPath=p/ChunkPlan.md",
		"comparison=working-changes&comparison=working-changes",
		"other=1",
		"path=a",
	]) {
		assert.equal(parseComparisonQuery(`http://local/?${query}`), undefined, query);
	}
	assert.deepEqual(parseComparisonQuery("http://local/"), { kind: "working-changes" });
	assert.deepEqual(parseComparisonQuery("http://local/?comparison=working-changes"), { kind: "working-changes" });
	const selection = { kind: "chunk-plan", planPath: "plans/😀 #?%/ChunkPlan.md" };
	const params = new URLSearchParams({
		comparison: selection.kind,
		planPath: selection.planPath,
		path: "literal #?%😀.md",
		context: "all",
	});
	assert.deepEqual(parseFileQuery(`http://local/?${params}`), { selection, path: "literal #?%😀.md", context: "all" });
	for (const suffix of ["&path=other", "&context=3", "&repo=x", "&unknown=x"])
		assert.equal(parseFileQuery(`http://local/?${params}${suffix}`), undefined);
});

function comparisonRouteDeps(discoverComparison: WorkspaceRouteDeps["discoverComparison"]): WorkspaceRouteDeps {
	const requests: WorkspaceRouteDeps["analysis"] = {
		run: (work, signal = new AbortController().signal) => work(signal, (pending) => pending),
	};
	return {
		root: "/selected",
		name: "Selected",
		guidance: { workspace: [], codebases: {} },
		repositories: [],
		analysis: requests,
		fileRequests: requests,
		changesRequests: requests,
		discoverComparison,
		analyze: createTreeAnalyzer({
			config: { workspace: { guide: "/guide", parents: [] }, guides: [], repositories: [], unavailable: [] },
			extensions: [],
		}).analyze,
	};
}

test("analysis keeps lazy observations in scope and closes it before responding", async () => {
	const root = "/selected";
	const tree = createWorkspaceTree({ root, repositories: [{ path: "." }], codebases: [] });
	tree.insert({ repo: ".", path: "a.ts", kind: "modified", base: { kind: "file" }, current: { kind: "file" } });
	const events: string[] = [];
	const deps = comparisonRouteDeps(async () => ({
		materialize: async () => assert.fail("Analysis requires scoped materialization"),
		withMaterialized: async ({ markdownBytes, signal }, use) => {
			assert.equal(markdownBytes, true);
			assert.equal(signal.aborted, false);
			events.push("open");
			try {
				return await use({
					tree,
					synthetic: false,
					currentByteSize: async (node, active) => {
						assert.equal(active.aborted, false);
						events.push(`current:${node.path}`);
						return 3;
					},
					byteSize: async (node, side, active) => {
						assert.equal(active.aborted, false);
						events.push(`size:${node.path}:${side}`);
						return { kind: "bytes", bytes: 4 };
					},
					readText: async (node, side, options) => {
						assert.equal(options.signal.aborted, false);
						events.push(`text:${node.path}:${side}:${options.maxBytes}`);
						return { kind: "text", content: "new", bytes: 3 };
					},
				});
			} finally {
				events.push("close");
			}
		},
		fileDiff: async () => ({ kind: "not_changed" }),
		fileContent: async () => ({ kind: "not_changed" }),
	}));
	deps.analyze = createTreeAnalyzer({
		config: { workspace: { guide: root, parents: [] }, guides: [], repositories: [], unavailable: [] },
		extensions: [
			{
				id: "workspace",
				annotateNode: async ({ node, source }) => {
					if (node.path !== "a.ts") return;
					assert.equal(source.synthetic, false);
					assert.equal(await source.currentByteSize(node), 3);
					assert.deepEqual(await source.byteSize(node, "base"), { kind: "bytes", bytes: 4 });
					assert.deepEqual(await source.readText(node, "current", { maxBytes: 17 }), {
						kind: "text",
						content: "new",
						bytes: 3,
					});
					events.push("annotated");
				},
			},
		],
	}).analyze;
	const response = await createWorkspaceRoutes(deps).request("/changes/analysis");
	assert.equal(response.status, 200);
	assert.deepEqual(events, ["open", "current:a.ts", "size:a.ts:base", "text:a.ts:current:17", "annotated", "close"]);
});

function chunkPlanQuery(name: string, path?: string) {
	return new URLSearchParams({
		comparison: "chunk-plan",
		planPath: `plans/${name}/ChunkPlan.md`,
		...(path === undefined ? {} : { path }),
	});
}

test("selected file reads skip analysis while concurrent selections keep their own discovery and refresh flags", async () => {
	const calls: { selection: ComparisonSelection; refresh: boolean | undefined }[] = [];
	const release = Promise.withResolvers<void>();
	const bothStarted = Promise.withResolvers<void>();
	let materializations = 0;
	let analyses = 0;
	const deps = comparisonRouteDeps(async (selection, refresh) => {
		calls.push({ selection, refresh });
		assert.equal(selection.kind, "chunk-plan");
		if (selection.kind !== "chunk-plan") throw new Error("Expected a plan");
		const name = selection.planPath.split("/")[1];
		return {
			withMaterialized,
			materialize: async ({ markdownBytes }) => {
				materializations++;
				assert.equal(markdownBytes, true);
				if (materializations === 2) bothStarted.resolve();
				await release.promise;
				const tree = createWorkspaceTree({ root: "/selected", repositories: [{ path: "." }], codebases: [] });
				tree.insert({
					repo: ".",
					path: `${name}.md`,
					kind: "added",
					current: { kind: "file" },
					statistics: { added: 1, removed: 0, binary: false },
				});
				return {
					tree,
					currentByteSize: async () => 1,
					comparison: { kind: "chunk-plan", planPath: selection.planPath, synthetic: true },
				};
			},
			fileDiff: async ({ path, context }) => {
				assert.equal(path, `${name}.md`);
				assert.equal(context, 3);
				return { kind: "not_changed" };
			},
			fileContent: async ({ path }) => {
				assert.equal(path, `${name}.md`);
				return { kind: "not_changed" };
			},
		};
	});
	const analyze = deps.analyze;
	deps.analyze = (...args) => {
		analyses++;
		assert.equal(args[1].synthetic, true);
		return analyze(...args);
	};
	const routes = createWorkspaceRoutes(deps);
	assert.deepEqual(await (await routes.request(`/changes/file?${chunkPlanQuery("a", "a.md")}`)).json(), {
		kind: "not_changed",
		codebases: {},
	});
	assert.equal(materializations, 0);
	assert.equal(analyses, 0);
	const a = routes.request(`/changes/analysis?${chunkPlanQuery("a")}`);
	const b = routes.request(`/changes/analysis?${chunkPlanQuery("b")}`);
	await bothStarted.promise;
	release.resolve();
	const results = await Promise.all([a, b].map(async (pending) => (await (await pending).json()) as WorkspaceAnalysis));
	assert.deepEqual(Object.keys(results[0]?.nodes ?? {}).sort(), [".", "a.md"]);
	assert.deepEqual(Object.keys(results[1]?.nodes ?? {}).sort(), [".", "b.md"]);
	assert.deepEqual(results[0]?.comparison, { kind: "chunk-plan", planPath: "plans/a/ChunkPlan.md", synthetic: true });
	assert.deepEqual(results[1]?.comparison, { kind: "chunk-plan", planPath: "plans/b/ChunkPlan.md", synthetic: true });
	assert.equal((await routes.request(`/changes/file?${chunkPlanQuery("b", "b.md")}`)).status, 200);
	assert.equal(materializations, 2);
	assert.equal(analyses, 2);
	assert.deepEqual(calls, [
		{ selection: { kind: "chunk-plan", planPath: "plans/a/ChunkPlan.md" }, refresh: false },
		{ selection: { kind: "chunk-plan", planPath: "plans/a/ChunkPlan.md" }, refresh: true },
		{ selection: { kind: "chunk-plan", planPath: "plans/b/ChunkPlan.md" }, refresh: true },
		{ selection: { kind: "chunk-plan", planPath: "plans/b/ChunkPlan.md" }, refresh: false },
	]);
});

test("analysis and file routes project source refusal diagnostics", async () => {
	const diagnostic: ComparisonDiagnostic = {
		path: "missing.md",
		action: "DELETE",
		code: "missing_baseline",
		message: "Baseline is unavailable",
	};
	const comparison = { kind: "chunk-plan", planPath: "plans/mixed/ChunkPlan.md", synthetic: true } as const;
	const tree = createWorkspaceTree({ root: "/selected", repositories: [], codebases: [] });
	const deps = comparisonRouteDeps(async () => ({
		withMaterialized,
		materialize: async () => ({ tree, diagnostics: [diagnostic], comparison, currentByteSize: async () => 7 }),
		fileDiff: async ({ path }) =>
			path === "missing.md"
				? { kind: "unavailable", path, baseline: { kind: "synthetic", planPath: comparison.planPath }, diagnostic }
				: { kind: "not_changed" },
		fileContent: async ({ path }) =>
			path === "missing.md"
				? { kind: "unavailable", path, baseline: { kind: "synthetic", planPath: comparison.planPath }, diagnostic }
				: { kind: "not_changed" },
	}));
	const routes = createWorkspaceRoutes(deps);
	const response = await routes.request(`/changes/analysis?${chunkPlanQuery("mixed")}`);
	assert.equal(response.status, 200);
	const result = (await response.json()) as WorkspaceAnalysis;
	assert.deepEqual(result.comparison, comparison);
	assert.deepEqual(result.diagnostics, [diagnostic]);
	const refused = await routes.request(`/changes/file?${chunkPlanQuery("mixed", "missing.md")}`);
	assert.equal(refused.status, 200);
	assert.deepEqual(await refused.json(), {
		kind: "unavailable",
		path: "missing.md",
		baseline: { kind: "synthetic", planPath: comparison.planPath },
		diagnostic,
		codebases: {},
	});
	assert.deepEqual(
		await (await routes.request(`/changes/file?${chunkPlanQuery("mixed", "outside-membership.md")}`)).json(),
		{ kind: "not_changed", codebases: {} },
	);
});

test("analysis and file selection errors translate to sanitized 400 or 403 responses", async () => {
	for (const [error, status, code, message] of [
		[new InvalidComparisonSelectionError("private details"), 400, "invalid_request", "Invalid request"],
		[new ComparisonUnavailableError("private details"), 400, "invalid_request", "Invalid request"],
		[new SourceForbiddenError("/outside/private/plan"), 403, "forbidden", "Request forbidden"],
	] as const) {
		const routes = createWorkspaceRoutes(
			comparisonRouteDeps(async () => {
				throw error;
			}),
		);
		for (const path of [`/changes/analysis?${chunkPlanQuery("a")}`, `/changes/file?${chunkPlanQuery("a", "a.md")}`]) {
			const response = await routes.request(path);
			assert.equal(response.status, status);
			assert.deepEqual(await response.json(), { error: { code, message } });
		}
	}
});
