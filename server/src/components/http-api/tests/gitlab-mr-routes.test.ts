import assert from "node:assert/strict";
import { test } from "node:test";
import type {
	GitLabMrIdentity,
	GitLabMrSelection,
	WorkspaceAnalysis,
	WorkspaceFileDiff,
} from "../../api-contract/index.ts";
import { type FileDiffResult, GitLabMrError, InvalidComparisonSelectionError } from "../../comparison/index.ts";
import { createTreeAnalyzer } from "../../tree-analysis/index.ts";
import { createWorkspaceTree } from "../../workspace-tree/index.ts";
import { apiError, createWorkspaceRoutes, type WorkspaceRouteDeps } from "../index.ts";
import { withMaterialized } from "./support/materialization.ts";

const root = "/selected";
const selection: GitLabMrSelection = { kind: "gitlab-mr", repository: ".", iid: 42 };
const pin: GitLabMrIdentity = {
	...selection,
	versionId: 7,
	base: "a".repeat(40),
	head: "b".repeat(40),
};
const query = "comparison=gitlab-mr&repo=.&mr=42";
const analysisPath = `/changes/analysis?${query}`;
const filePath = `/changes/file?${query}&path=readme.md`;
const link = "https://gitlab.example/group/project/-/merge_requests/42";
const resolvePath = "/changes/gitlab-mr/resolve";
const resolveQuery = new URLSearchParams({ url: link });
const pinWithPrivateData = { ...pin, privateDirectory: "/tmp/forge-revisions-private" };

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

test("MR query grammar rejects irrelevant and malformed inputs before discovery", async () => {
	const api = routes();
	for (const params of [
		"comparison=gitlab-mr",
		"comparison=gitlab-mr&repo=.&mr=",
		"comparison=gitlab-mr&repo=&mr=42",
		"comparison=gitlab-mr&repo=../app&mr=42",
		"comparison=gitlab-mr&repo=%2fapp&mr=42",
		"comparison=gitlab-mr&repo=app%5cname&mr=42",
		"comparison=gitlab-mr&repo=app%00name&mr=42",
		"comparison=working-changes&repo=.&mr=42",
		"comparison=chunk-plan&planPath=test/ChunkPlan.md&mr=42",
		`${query}&repo=app`,
		`${query}&mr=43`,
		`${query}&planPath=test/ChunkPlan.md`,
		`${query}&versionId=7`,
		...["0", "-1", "01", "1.5", "1e2", "%2b42", "%2042", "9007199254740992"].map(
			(iid) => `comparison=gitlab-mr&repo=.&mr=${iid}`,
		),
	]) {
		for (const path of [`/changes/analysis?${params}`, `/changes/file?${params}&path=readme.md`]) {
			const response = await api.request(path);
			assert.equal(response.status, 400, path);
			assert.deepEqual(await response.json(), apiError("invalid_request"));
		}
	}
});

test("MR reads capture each source result's pin and preserve literal paths and the commit baseline", async () => {
	const path = "c:notes\\archive #?%2F.md";
	const repository = "group/space %2F";
	const comparison = { ...pinWithPrivateData, repository };
	const expectedPin = { ...pin, repository };
	const baseline = { kind: "commit", oid: pin.base } as const;
	const represented = {
		comparison,
		path,
		repo: repository,
		baseline,
		context: "all" as const,
		changeKind: "modified" as const,
		base: { path, kind: "file" as const, mode: "100644", present: true },
		current: { path, kind: "file" as const, mode: "100755", present: true },
		statistics: { added: 1, removed: 1, binary: false },
	};
	const fileResults: FileDiffResult[] = [
		{ ...represented, kind: "text", patch: "@@ -1 +1 @@\n-a\n+b\n" },
		{ ...represented, kind: "metadata_only" },
		{
			...represented,
			kind: "unsupported",
			reason: "binary",
			statistics: { added: 0, removed: 0, binary: true },
		},
		{ ...represented, kind: "unsupported", reason: "encoding" },
		{ ...represented, kind: "unsupported", reason: "too_large", limitBytes: 123 },
		{ kind: "not_changed", comparison },
	];
	const refreshes: (boolean | undefined)[] = [];
	const tree = createWorkspaceTree({ root, repositories: [], codebases: [] });
	const api = routes({
		discoverComparison: async (requested, refresh) => {
			assert.deepEqual(requested, { ...selection, repository });
			refreshes.push(refresh);
			return {
				withMaterialized,
				materialize: async ({ markdownBytes }) => {
					assert.equal(markdownBytes, true);
					return { tree, comparison, currentByteSize: async () => 0 };
				},
				fileDiff: async ({ path: selected, context }) => {
					assert.equal(selected, path);
					assert.equal(context, "all");
					return fileResults.shift() ?? assert.fail("Unexpected file read");
				},
				fileContent: async () => ({ kind: "not_changed", comparison }),
			};
		},
	});
	const params = new URLSearchParams({ comparison: "gitlab-mr", repo: repository, mr: "42" });
	const analysis = await api.request(`/changes/analysis?${params}`);
	assert.equal(analysis.status, 200);
	assert.deepEqual(((await analysis.json()) as WorkspaceAnalysis).comparison, expectedPin);
	params.set("path", path);
	params.set("context", "all");
	const expected = fileResults.map(({ comparison: _private, ...file }) => ({
		...file,
		codebases: {},
		comparison: expectedPin,
	}));
	for (const result of expected) {
		const response = await api.request(`/changes/file?${params}`);
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), result);
	}
	assert.deepEqual(refreshes, [true, ...expected.map(() => false)]);
});

test("literal path handling preserves MR containment and local comparison restrictions", async () => {
	const api = routes();
	for (const path of ["/file", "../file", "dir/../file", "dir//file", ".git/config", "nul\0name"]) {
		const response = await api.request(`/changes/file?${query}&${new URLSearchParams({ path })}`);
		assert.equal(response.status, 400, path);
	}
	for (const path of ["c:notes.md", "notes\\archive.md"]) {
		for (const selection of ["comparison=working-changes", "comparison=chunk-plan&planPath=test/ChunkPlan.md"]) {
			const response = await api.request(`/changes/file?${selection}&${new URLSearchParams({ path })}`);
			assert.equal(response.status, 400, path);
		}
	}
});

test("MR discovery and file failures expose a stable recoverable envelope and allow retry", async () => {
	const privateError = new GitLabMrError("transport failed in /private with token");
	let fail = true;
	const tree = createWorkspaceTree({ root, repositories: [], codebases: [] });
	const api = routes({
		discoverComparison: async (requested, refresh) => {
			if (requested.kind === "working-changes") {
				assert.equal(refresh, true);
				return {
					withMaterialized,
					materialize: async () => ({ tree, currentByteSize: async () => 0 }),
					fileDiff: async () => assert.fail("Unexpected working file read"),
					fileContent: async () => assert.fail("Unexpected working file content read"),
				};
			}
			assert.deepEqual(requested, selection);
			if (refresh && fail) throw privateError;
			return {
				withMaterialized,
				materialize: async () => ({ tree, comparison: pin, currentByteSize: async () => 0 }),
				fileDiff: async () => {
					if (fail) throw privateError;
					return { kind: "not_changed", comparison: pin };
				},
				fileContent: async () => {
					if (fail) throw privateError;
					return { kind: "not_changed", comparison: pin };
				},
			};
		},
	});
	for (const path of [analysisPath, filePath]) {
		const response = await api.request(path);
		assert.equal(response.status, 503);
		assert.deepEqual(await response.json(), apiError("comparison_unavailable"));
	}
	const changes = await api.request(`/changes?${query}`);
	assert.equal(changes.status, 200);
	assert.deepEqual(await changes.json(), { changes: [], codebases: {} });
	fail = false;
	for (const path of [analysisPath, filePath]) {
		const response = await api.request(path);
		assert.equal(response.status, 200);
		assert.deepEqual(((await response.json()) as WorkspaceAnalysis | WorkspaceFileDiff).comparison, pin);
	}
});

test("lazy MR text failures during annotation return comparison_unavailable without handler attribution", async () => {
	const tree = createWorkspaceTree({ root, repositories: [{ path: "." }], codebases: [] });
	tree.insert({ repo: ".", path: "readme.md", kind: "added", current: { kind: "file" } });
	let reads = 0;
	const api = routes({
		discoverComparison: async () => ({
			materialize: async () => assert.fail("Expected scoped MR analysis"),
			withMaterialized: async (_, use) =>
				use({
					tree,
					comparison: pin,
					synthetic: false,
					currentByteSize: async () => 0,
					byteSize: async () => assert.fail("Unexpected size probe"),
					readText: async () => {
						reads++;
						throw new GitLabMrError("object unavailable in /private");
					},
				}),
			fileDiff: async () => assert.fail("Unexpected file diff"),
			fileContent: async () => assert.fail("Unexpected file content"),
		}),
		analyze: createTreeAnalyzer({
			config: { workspace: { guide: root, parents: [] }, guides: [], repositories: [], unavailable: [] },
			extensions: [
				{
					id: "workspace",
					annotateNode: async ({ node, source }) => {
						if (node.path === "readme.md") await source.readText(node, "current");
					},
				},
			],
		}).analyze,
	});
	const response = await api.request(analysisPath);
	assert.equal(reads, 1);
	assert.equal(response.status, 503);
	assert.deepEqual(await response.json(), apiError("comparison_unavailable"));
});

test("MR link resolution requires one URL, projects only selection and sanitizes refusals", async () => {
	const calls: { url: string; signal: AbortSignal }[] = [];
	const api = routes({
		resolveGitLabMr: async (url, signal) => {
			calls.push({ url, signal });
			if (url === "malformed") throw new InvalidComparisonSelectionError("/private");
			if (url !== link) throw new GitLabMrError("multiple bindings in /private");
			return { ...selection, privatePath: "/private" };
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
		["https://gitlab.example/group/ambiguous/-/merge_requests/42", 503, "comparison_unavailable"],
	] as const) {
		const refusal = await api.request(`${resolvePath}?${new URLSearchParams({ url })}`);
		assert.equal(refusal.status, status);
		assert.deepEqual(await refusal.json(), apiError(code));
	}
});
