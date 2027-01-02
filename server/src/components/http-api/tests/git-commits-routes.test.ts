import assert from "node:assert/strict";
import { test } from "node:test";
import type {
	GitCommitsIdentity,
	GitCommitsSelection,
	WorkspaceAnalysis,
	WorkspaceFileDiff,
} from "../../api-contract/index.ts";
import { InvalidComparisonSelectionError, LocalGitComparisonError } from "../../comparison/index.ts";
import { createTreeAnalyzer } from "../../tree-analysis/index.ts";
import { createWorkspaceTree } from "../../workspace-tree/index.ts";
import { apiError, createWorkspaceRoutes, type WorkspaceRouteDeps } from "../index.ts";
import { withMaterialized } from "./support/materialization.ts";

const root = "/selected";
const query = "comparison=git-commits&repo=.&mode=single";
const pin: GitCommitsIdentity = { kind: "git-commits", repository: ".", base: null, head: "a".repeat(40) };

function routes(deps: Partial<WorkspaceRouteDeps> = {}) {
	const requests: WorkspaceRouteDeps["analysis"] = {
		run: (work, signal = new AbortController().signal) => work(signal, (pending) => pending),
	};
	return createWorkspaceRoutes({
		root,
		name: "Selected",
		guidance: { workspace: [], codebases: {} },
		repositories: [],
		analysis: requests,
		fileRequests: requests,
		changesRequests: requests,
		discoverComparison: async () => assert.fail("Unexpected discovery"),
		analyze: createTreeAnalyzer({
			config: { workspace: { guide: root, parents: [] }, guides: [], repositories: [], unavailable: [] },
			extensions: [],
		}).analyze,
		...deps,
	});
}

test("local comparison rejects malformed selections before discovery", async () => {
	const api = routes();
	const malformed = [
		"comparison=git-commits",
		"comparison=git-commits&repo=..&mode=single&commit=HEAD",
		"comparison=git-commits&repo=.&mode=triple&base=HEAD&head=main",
		"comparison=git-commits&repo=.&mode=range&base=HEAD",
		"comparison=git-commits&repo=.&mode=range&base=HEAD&head=main&commit=main",
		`${query}&commit=HEAD&base=main`,
		`${query}&commit=HEAD&commit=main`,
		`${query}&commit=HEAD&mode=single`,
		`${query}&commit=HEAD&version=1`,
		...[
			"",
			"--help",
			"HEAD:path",
			":0:path",
			"HEAD..main",
			"HEAD...main",
			"^HEAD",
			"HEAD^!",
			"HEAD^@",
			"HEAD^-2",
			"HEAD\nmain",
			"HEAD\0",
			"a".repeat(8192),
		].map((commit) => `${query}&${new URLSearchParams({ commit })}`),
	];
	for (const params of malformed) {
		for (const url of [`/changes/analysis?${params}`, `/changes/file?${params}&path=readme.md`]) {
			const response = await api.request(url);
			assert.equal(response.status, 400, url);
			assert.deepEqual(await response.json(), apiError("invalid_request"));
		}
	}
	for (const path of ["/file", "../file", "dir//file", ".git/config", "nul\0name"]) {
		const response = await api.request(`/changes/file?${query}&commit=HEAD&${new URLSearchParams({ path })}`);
		assert.equal(response.status, 400, path);
	}
});

test("local root analysis and both file contexts project the same pin and preserve literal paths", async () => {
	const tree = createWorkspaceTree({ root, repositories: [], codebases: [] });
	const comparison = { ...pin, privateDirectory: "/private" };
	const path = "c:notes\\archive #?%2F.md";
	const commit = ":/root %2F commit";
	const refreshes: (boolean | undefined)[] = [];
	const api = routes({
		discoverComparison: async (selection, refresh) => {
			assert.deepEqual(selection, { kind: "git-commits", repository: ".", mode: "single", commit });
			refreshes.push(refresh);
			return {
				withMaterialized,
				materialize: async ({ markdownBytes }) => {
					assert.equal(markdownBytes, true);
					return { tree, comparison, currentByteSize: async () => 0 };
				},
				fileDiff: async ({ path: selected, context }) =>
					selected === path
						? {
								kind: "text",
								path,
								repo: ".",
								baseline: { kind: "empty-tree" },
								context,
								changeKind: "added",
								base: { path, kind: "file", present: false },
								current: { path, kind: "file", present: true, mode: "100644" },
								statistics: { added: 1, removed: 0, binary: false },
								patch: "@@ -0,0 +1 @@\n+root\n",
								comparison,
							}
						: { kind: "not_changed", comparison },
				fileContent: async ({ path: selected }) =>
					selected === path
						? {
								kind: "text",
								path,
								repo: ".",
								baseline: { kind: "empty-tree" },
								changeKind: "added",
								base: { path, kind: "file", present: false },
								current: { path, kind: "file", present: true, mode: "100644" },
								statistics: { added: 1, removed: 0, binary: false },
								side: "current",
								content: "root\n",
								comparison,
							}
						: { kind: "not_changed", comparison },
			};
		},
	});
	const params = `${query}&${new URLSearchParams({ commit })}`;
	const analysis = await api.request(`/changes/analysis?${params}`);
	assert.equal(analysis.status, 200);
	assert.deepEqual(((await analysis.json()) as WorkspaceAnalysis).comparison, pin);
	for (const context of ["3", "all"] as const) {
		const response = await api.request(`/changes/file?${params}&${new URLSearchParams({ path, context })}`);
		assert.equal(response.status, 200);
		const result = (await response.json()) as WorkspaceFileDiff;
		assert.equal(result.kind, "text");
		assert.deepEqual(result.comparison, pin);
		assert.deepEqual(result.baseline, { kind: "empty-tree" });
		assert.equal(result.context, context === "3" ? 3 : "all");
		assert.equal(result.path, path);
	}
	const unchanged = await api.request(`/changes/file?${params}&path=absent`);
	assert.equal(unchanged.status, 200);
	assert.deepEqual(await unchanged.json(), { kind: "not_changed", comparison: pin, codebases: {} });
	assert.deepEqual(refreshes, [true, false, false, false]);
});

test("local range forwards each expression and sanitizes comparison refusals and deadlines", async () => {
	const base = "tag@{yesterday}";
	const head = "origin/master~5";
	const params = new URLSearchParams({ comparison: "git-commits", repo: ".", mode: "range", base, head });
	const api = routes({
		discoverComparison: async (selection) => {
			assert.deepEqual(selection, { kind: "git-commits", repository: ".", mode: "range", base, head });
			throw new LocalGitComparisonError("missing object in /private");
		},
		fileRequests: {
			run: async (_work, _signal, timeoutReason) => {
				assert.ok(timeoutReason instanceof LocalGitComparisonError);
				throw timeoutReason;
			},
		},
	});
	for (const url of [`/changes/analysis?${params}`, `/changes/file?${params}&path=readme.md`]) {
		const response = await api.request(url);
		assert.equal(response.status, 503);
		assert.deepEqual(await response.json(), apiError("comparison_unavailable"));
	}
});

test("commit link resolution requires one URL, projects only selection and sanitizes refusals", async () => {
	const resolvePath = "/changes/git-commits/resolve";
	const link = "https://gitlab.example/group/project/-/commit/0123456789abcdef0123456789abcdef01234567";
	const selection: Extract<GitCommitsSelection, { mode: "single" }> = {
		kind: "git-commits",
		repository: ".",
		mode: "single",
		commit: "0123456789abcdef0123456789abcdef01234567",
	};
	const resolveQuery = new URLSearchParams({ url: link });
	const calls: { url: string; signal: AbortSignal }[] = [];
	const api = routes({
		resolveGitCommit: async (url, signal) => {
			calls.push({ url, signal });
			if (url === "malformed") throw new InvalidComparisonSelectionError("/private");
			if (url !== link) throw new LocalGitComparisonError("multiple bindings in /private");
			return { ...selection, privatePath: "/private" } as Extract<GitCommitsSelection, { mode: "single" }>;
		},
	});
	for (const params of ["", "url=", "link=unused", `${resolveQuery}&url=duplicate`, `${resolveQuery}&repo=.`]) {
		const response = await api.request(`${resolvePath}?${params}`);
		assert.equal(response.status, 400);
		assert.deepEqual(await response.json(), apiError("invalid_request"));
	}
	assert.equal(calls.length, 0);
	const disabled = await routes().request(`${resolvePath}?${resolveQuery}`);
	assert.equal(disabled.status, 503);
	assert.deepEqual(await disabled.json(), apiError("comparison_unavailable"));
	const response = await api.request(`${resolvePath}?${resolveQuery}`);
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.deepEqual(await response.json(), selection);
	assert.equal(calls[0]?.url, link);
	assert.equal(calls[0]?.signal.aborted, false);
	for (const [url, status, code] of [
		["malformed", 400, "invalid_request"],
		["https://gitlab.example/group/ambiguous/-/commit/0123456", 503, "comparison_unavailable"],
	] as const) {
		const refusal = await api.request(`${resolvePath}?${new URLSearchParams({ url })}`);
		assert.equal(refusal.status, status);
		assert.deepEqual(await refusal.json(), apiError(code));
	}
});
