import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type ComparisonSource,
	ComparisonUnavailableError,
	comparisonSelectionKey,
	InvalidComparisonSelectionError,
} from "../../components/comparison/index.ts";
import { createComparisonSelector } from "../comparison-selection.ts";
import { withMaterialized } from "./support/materialization.ts";

const workingChanges: ComparisonSource = {
	async discover() {
		throw new Error("Selecting a source must not discover it");
	},
};
const repository = { status: "available", path: "app", gitRoot: "/workspace/app" } as const;
const mr = { kind: "gitlab-mr", repository: "app", iid: 42 } as const;

test("comparison selection resolves typed inputs before opening a source", async () => {
	let calls = 0;
	const select = createComparisonSelector({
		repositories: [repository, { status: "missing", path: "missing" }],
		workingChanges,
		createGitLabMr: (input) => {
			calls++;
			assert.deepEqual(input, { repository, iid: 42 });
			return {
				async discover() {
					return {
						withMaterialized,
						async materialize() {
							throw new Error("A file read must not materialize the tree");
						},
						async fileDiff() {
							return { kind: "not_changed" };
						},
						async fileContent() {
							return { kind: "not_changed" };
						},
					};
				},
			};
		},
	});
	assert.equal(select({ kind: "working-changes" }), workingChanges);
	for (const repository of ["missing", "/workspace/app", "unknown"]) {
		assert.throws(() => select({ ...mr, repository }), /repository is not available/);
	}
	for (const iid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
		assert.throws(() => select({ ...mr, iid }), /Invalid GitLab MR IID/);
	}
	assert.equal(calls, 0);
	const signal = new AbortController().signal;
	const discovered = await select(mr).discover(signal);
	assert.deepEqual(await discovered.fileDiff({ path: "app/example.ts", context: 3, signal }), { kind: "not_changed" });
	assert.equal(calls, 1);
});

const planPath = "plans/ZDreamer/30476-SeriyaDorabotok2Po/02-MarkdownCharacterDeltas/ChunkPlan.md";
const chunkPlan = { kind: "chunk-plan", planPath } as const;

test("a ChunkPlan selection passes the exact plan path to its source", () => {
	const preview: ComparisonSource = {
		async discover() {
			throw new Error("Selecting a plan must not discover it");
		},
	};
	const requests: string[] = [];
	const select = createComparisonSelector({
		repositories: [],
		workingChanges,
		createChunkPlan: ({ planPath }) => {
			requests.push(planPath);
			return preview;
		},
	});
	for (const path of [
		"",
		`/${planPath}`,
		`./${planPath}`,
		"plans/../ChunkPlan.md",
		"plans//ChunkPlan.md",
		".GIT/ChunkPlan.md",
		"C:ChunkPlan.md",
		"plans\\ChunkPlan.md",
		"plans\0/ChunkPlan.md",
		"plans/IssueSpec.md",
	]) {
		assert.throws(() => select({ ...chunkPlan, planPath: path }), /Invalid ChunkPlan path/);
	}
	assert.deepEqual(requests, []);
	assert.equal(select(chunkPlan), preview);
	assert.deepEqual(requests, [planPath]);
});

test("an unwired comparison does not fall back to working changes", () => {
	const select = createComparisonSelector({ repositories: [repository], workingChanges });
	assert.throws(() => select(mr), /GitLab MR comparison is not available/);
	assert.throws(() => select(chunkPlan), /ChunkPlan preview is not available/);
});

test("selection keys are structural and cannot collide across components", () => {
	assert.equal(comparisonSelectionKey({ ...chunkPlan }), comparisonSelectionKey(chunkPlan));
	const selections = [
		{ kind: "working-changes" },
		chunkPlan,
		{ kind: "chunk-plan", planPath: "gitlab-mr/app/42/ChunkPlan.md" },
		mr,
		{ kind: "gitlab-mr", repository: "app:4", iid: 2 },
		{ kind: "gitlab-mr", repository: "app", iid: 42 },
	] as const;
	assert.equal(new Set(selections.map(comparisonSelectionKey)).size, selections.length - 1);
});

test("selector distinguishes invalid inputs from unavailable comparisons", () => {
	const select = createComparisonSelector({
		repositories: [repository],
		workingChanges,
		createChunkPlan: () => workingChanges,
		createGitLabMr: () => workingChanges,
	});
	assert.throws(() => select({ ...chunkPlan, planPath: "../ChunkPlan.md" }), InvalidComparisonSelectionError);
	assert.throws(() => select({ ...mr, iid: 0 }), InvalidComparisonSelectionError);
	assert.throws(() => select({ ...mr, repository: "missing" }), ComparisonUnavailableError);
	const unwired = createComparisonSelector({ repositories: [], workingChanges });
	assert.throws(() => unwired(chunkPlan), ComparisonUnavailableError);
});
