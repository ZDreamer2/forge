import assert from "node:assert/strict";
import { test } from "node:test";
import { FILE_CONTENT_LIMIT, GitOutputLimitError } from "../../../lib/git/index.ts";
import { createWorkspaceTree } from "../../workspace-tree/index.ts";
import { withFileObservations } from "../internal/file-observation.ts";

const signal = new AbortController().signal;

test("observation authority is snapshotted and checked before limits and availability", async () => {
	const tree = createWorkspaceTree({ root: "/workspace", repositories: [{ path: "." }], codebases: [] });
	const node = tree.insert({
		repo: ".",
		path: "dir/file",
		current: { kind: "file" },
		statistics: { added: 0, removed: 0, binary: true },
	});
	const materialized = { tree, currentByteSize: async () => 1 };
	const live = await withFileObservations(signal, async (scope) => {
		const synthetic = scope(materialized);
		const live = scope(materialized, { size: async () => 1, read: async () => assert.fail("unexpected payload read") });
		assert.equal(synthetic.synthetic, true);
		assert.equal(live.synthetic, false);
		const forged = tree.insert({ repo: ".", path: "later", current: { kind: "file" } });
		for (const foreign of [forged, { ...node }]) {
			await assert.rejects(live.currentByteSize(foreign, signal), /not in this materialized/);
			await assert.rejects(live.byteSize(foreign, "current", signal), /not in this materialized/);
			await assert.rejects(synthetic.readText(foreign, "base", { signal, maxBytes: -1 }), /not in this materialized/);
		}
		for (const maxBytes of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN]) {
			await assert.rejects(synthetic.readText(node, "base", { signal, maxBytes }), TypeError);
		}
		for (const path of [".", "dir"]) {
			const directory = tree.nodes.get(path);
			assert.ok(directory);
			assert.deepEqual(await live.byteSize(directory, "current", signal), { kind: "unavailable", reason: "non_file" });
			assert.deepEqual(await synthetic.readText(directory, "current", { signal }), {
				kind: "unavailable",
				reason: "synthetic",
			});
		}
		assert.deepEqual(await live.readText(node, "base", { signal }), { kind: "unavailable", reason: "absent" });
		assert.deepEqual(await live.readText(node, "current", { signal }), { kind: "unavailable", reason: "binary" });
		assert.deepEqual(await live.byteSize(node, "current", signal), { kind: "bytes", bytes: 1 });
		return live;
	});
	await assert.rejects(live.readText({ ...node }, "base", { signal, maxBytes: -1 }), /closed/);
	await assert.rejects(
		live.readText(node, "current", { signal: AbortSignal.abort(new Error("cancelled")) }),
		/cancelled/,
	);
});

test("decode refusals report the raw payload size", async () => {
	const tree = createWorkspaceTree({ root: "/workspace", repositories: [{ path: "." }], codebases: [] });
	const node = tree.insert({ repo: ".", path: "file", current: { kind: "file" } });
	await withFileObservations(signal, async (scope) => {
		for (const [payload, reason] of [
			[Buffer.from("☃\0"), "binary"],
			[Buffer.from([0xff]), "encoding"],
		] as const) {
			const live = scope(
				{ tree, currentByteSize: async () => payload.length },
				{ size: async () => payload.length, read: async () => payload },
			);
			assert.deepEqual(await live.readText(node, "current", { signal }), {
				kind: "unavailable",
				reason,
				bytes: payload.length,
			});
		}
	});
});

test("text caps default and clamp to the file limit without excluding empty files", async () => {
	const tree = createWorkspaceTree({ root: "/workspace", repositories: [{ path: "." }], codebases: [] });
	const node = tree.insert({ repo: ".", path: "file", current: { kind: "file" } });
	await withFileObservations(signal, async (scope) => {
		const live = scope(
			{ tree, currentByteSize: async () => 0 },
			{
				size: async () => 0,
				async read(_node, _side, limit) {
					if (limit === 0) return Buffer.alloc(0);
					assert.equal(limit, FILE_CONTENT_LIMIT);
					throw new GitOutputLimitError("too large");
				},
			},
		);
		assert.deepEqual(await live.readText(node, "current", { signal, maxBytes: 0 }), {
			kind: "text",
			content: "",
			bytes: 0,
		});
		for (const maxBytes of [undefined, FILE_CONTENT_LIMIT + 1]) {
			assert.deepEqual(await live.readText(node, "current", { signal, maxBytes }), {
				kind: "unavailable",
				reason: "too_large",
				limitBytes: FILE_CONTENT_LIMIT,
			});
		}
	});
});
