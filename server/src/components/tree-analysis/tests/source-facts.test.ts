import assert from "node:assert/strict";
import { test } from "node:test";
import { createAnalysisTree, createWorkspaceTree } from "../../workspace-tree/index.ts";
import { createSourceFacts, type SourceOptions } from "../internal/source-facts.ts";

const unavailable = (reason: string) => ({ kind: "unavailable", reason });
const tooLarge = (limitBytes: number) => ({ kind: "unavailable", reason: "too_large", limitBytes }) as const;
const budget = unavailable("budget_exceeded");
const text = { kind: "text", content: "é", bytes: 2 } as const;
function fixture(overrides: Partial<SourceOptions> = {}, maxTextBytesPerRun = 4, maxTextReadsPerRun = 3) {
	const base = createWorkspaceTree({ root: "/workspace", codebases: [], repositories: [{ path: "." }] });
	base.insert({ path: "a", repo: ".", kind: "modified", base: { kind: "file" }, current: { kind: "file" } });
	base.insert({
		path: "b",
		repo: ".",
		kind: "added",
		current: { kind: "file" },
		statistics: { added: 0, removed: 0, binary: true },
	});
	const checkActive = () => {};
	const tree = createAnalysisTree(base, { checkActive, currentHandler: () => ({ id: "test" }) });
	const node = tree.nodes.get("a");
	const binary = tree.nodes.get("b");
	assert.ok(node && binary);
	const source = createSourceFacts(
		{
			tree,
			checkActive,
			signal: new AbortController().signal,
			synthetic: false,
			currentByteSize: async () => 42,
			byteSize: async () => assert.fail("unexpected size"),
			readText: async () => assert.fail("unexpected read"),
			...overrides,
		},
		{ maxTextBytesPerRun, maxTextReadsPerRun },
	);
	return { node, binary, root: tree.root, ...source.facts };
}

test("validation precedes local refusals; previews keep represented sizes separate", async () => {
	const preview = fixture({ synthetic: true });
	const { node, binary, root, readText, byteSize } = fixture();
	await assert.rejects(preview.readText(node, "current"), TypeError);
	// @ts-expect-error Invalid side supplied by JavaScript.
	await assert.rejects(preview.byteSize(preview.node, "other"), TypeError);
	for (const maxBytes of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1])
		await assert.rejects(preview.readText(preview.binary, "base", { maxBytes }), TypeError);
	assert.equal(await preview.currentByteSize(preview.node), 42);
	assert.deepEqual(await preview.byteSize(preview.node, "current"), unavailable("synthetic"));
	assert.deepEqual(await preview.readText(preview.binary, "current"), unavailable("synthetic"));
	assert.deepEqual(await byteSize(root, "current"), unavailable("non_file"));
	assert.deepEqual(await readText(binary, "base"), unavailable("absent"));
	assert.deepEqual(await readText(binary, "current", { maxBytes: 0 }), unavailable("binary"));
});

test("concurrent upgrades and smaller limits reuse known raw lengths even after exhaustion", async () => {
	for (const outcome of [
		text,
		{ kind: "unavailable", reason: "binary", bytes: 2 },
		{ kind: "unavailable", reason: "encoding", bytes: 2 },
	] as const) {
		const calls: number[] = [];
		const { node, readText } = fixture(
			{
				readText: async (_, __, { maxBytes }) => {
					calls.push(maxBytes);
					return maxBytes < 2 ? tooLarge(maxBytes) : outcome;
				},
			},
			2,
			2,
		);
		const read = (maxBytes: number) => readText(node, "base", { maxBytes });
		const expected = outcome.kind === "text" ? text : unavailable(outcome.reason);
		assert.deepEqual(await Promise.all([read(0), read(4), read(2), read(1)]), [
			tooLarge(0),
			expected,
			expected,
			tooLarge(1),
		]);
		assert.deepEqual(await read(1), tooLarge(1));
		assert.deepEqual(await read(2), expected);
		assert.deepEqual(await readText(node, "current"), budget);
		assert.deepEqual(calls, [0, 2]);
	}
});

test("a budget-limited refusal establishes only a lower bound and consumes no bytes", async () => {
	const calls: number[] = [];
	const { node, readText } = fixture(
		{
			readText: async (_, side, { maxBytes }) => {
				calls.push(maxBytes);
				return side === "current" ? text : tooLarge(maxBytes);
			},
		},
		3,
	);
	assert.deepEqual(await readText(node, "base", { maxBytes: 1 }), tooLarge(1));
	assert.deepEqual(await readText(node, "base"), budget);
	assert.deepEqual(await readText(node, "base", { maxBytes: 3 }), tooLarge(3));
	assert.deepEqual(await readText(node, "base"), budget);
	assert.deepEqual(await readText(node, "current"), text);
	assert.deepEqual(await readText(node, "base", { maxBytes: 2 }), tooLarge(2));
	assert.deepEqual(calls, [1, 3, 3]);
});

test("unknown refusal lengths charge the cap but do not claim a file size; zero-byte probes still fit", async () => {
	const calls: number[] = [];
	const { node, readText } = fixture({
		readText: async (_, side, { maxBytes }) => {
			calls.push(maxBytes);
			return side === "base" ? { kind: "unavailable", reason: "encoding" } : { kind: "text", content: "", bytes: 0 };
		},
	});
	assert.deepEqual(await readText(node, "base"), unavailable("encoding"));
	assert.deepEqual(await readText(node, "base", { maxBytes: 1 }), unavailable("encoding"));
	assert.deepEqual(await readText(node, "current"), budget);
	assert.deepEqual(await readText(node, "current", { maxBytes: 0 }), { kind: "text", content: "", bytes: 0 });
	assert.deepEqual(calls, [4, 0]);
});

test("errors count toward the attempt cap independently of payload and caller limits", async () => {
	const { node, readText } = fixture(
		{
			readText: async (_, side, { maxBytes }) => {
				assert.equal(maxBytes, 1024 * 1024);
				if (side === "base") throw new Error("drift");
				return tooLarge(maxBytes);
			},
		},
		2 ** 24,
		2,
	);
	await assert.rejects(readText(node, "base"), /drift/);
	assert.deepEqual(await readText(node, "current", { maxBytes: 2 ** 21 }), tooLarge(1024 * 1024));
	const capped = fixture(
		{
			readText: async () => {
				throw new Error("failed attempt");
			},
		},
		10,
		1,
	);
	await assert.rejects(capped.readText(capped.node, "base"), /failed attempt/);
	assert.deepEqual(await capped.readText(capped.node, "current"), budget);
});

test("text fan-out settles the entire backlog on exhaustion or cancellation", async () => {
	const base = createWorkspaceTree({ root: "/workspace", codebases: [], repositories: [{ path: "." }] });
	for (let i = 0; i < 512; i++) base.insert({ path: `${i}`, repo: ".", kind: "added", current: { kind: "file" } });
	for (const cancel of [false, true]) {
		const controller = new AbortController();
		const gate = Promise.withResolvers<void>();
		const checkActive = () => controller.signal.throwIfAborted();
		const tree = createAnalysisTree(base, { checkActive, currentHandler: () => ({ id: "test" }) });
		let attempts = 0;
		const { facts, close } = createSourceFacts(
			{
				tree,
				checkActive,
				signal: controller.signal,
				synthetic: false,
				currentByteSize: async () => 1,
				byteSize: async () => ({ kind: "bytes", bytes: 1 }),
				async readText() {
					attempts++;
					await gate.promise;
					return text;
				},
			},
			{ maxTextBytesPerRun: 4096, maxTextReadsPerRun: 3 },
		);
		const reads = tree.root.children.map((node) => facts.readText(node, "current"));
		const first = tree.root.children[0];
		assert.ok(first);
		assert.deepEqual(await facts.byteSize(first, "current"), { kind: "bytes", bytes: 1 });
		assert.equal(attempts, 1);
		if (cancel) controller.abort();
		gate.resolve();
		if (cancel) {
			for (const result of await Promise.allSettled(reads)) assert.equal(result.status, "rejected");
			assert.equal(attempts, 1);
		} else {
			const results = await Promise.all(reads);
			assert.equal(attempts, 3);
			assert.deepEqual(results.slice(0, 3), [text, text, text]);
			for (const result of results.slice(3)) assert.deepEqual(result, budget);
		}
		close();
	}
});

test("size probes bypass queued text but share two slots; serialized reads use settled payload", async () => {
	const release = Promise.withResolvers<void>();
	const calls: string[] = [];
	const { node, readText, byteSize, currentByteSize } = fixture({
		readText: async (_, side, { maxBytes }) => {
			calls.push(`${side}:${maxBytes}`);
			await release.promise;
			return side === "base" ? { kind: "unavailable", reason: "binary", bytes: 2 } : text;
		},
		byteSize: async () => {
			calls.push("size");
			await release.promise;
			return { kind: "bytes", bytes: 2 };
		},
		currentByteSize: async () => {
			calls.push("currentSize");
			return 2;
		},
	});
	const first = readText(node, "base");
	const next = readText(node, "current");
	const size = byteSize(node, "base");
	assert.equal(size, byteSize(node, "base"));
	const current = currentByteSize(node);
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(calls, ["base:4", "size"]);
	release.resolve();
	assert.deepEqual(await Promise.all([first, next, size, current]), [
		unavailable("binary"),
		text,
		{ kind: "bytes", bytes: 2 },
		2,
	]);
	assert.deepEqual(calls.slice(2).sort(), ["current:2", "currentSize"]);
});
