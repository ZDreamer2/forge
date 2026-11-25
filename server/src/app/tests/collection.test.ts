import assert from "node:assert/strict";
import { test } from "node:test";
import { createCollection } from "../collection.ts";

test("discovery is shared and retained until refreshed", async () => {
	const working = { kind: "working-changes" } as const;
	let calls = 0;
	let finish = Promise.withResolvers<number>();
	const collection = createCollection({
		collect: async () => {
			calls++;
			return finish.promise;
		},
	});
	const first = collection.collect(working);
	assert.strictEqual(collection.collect(working), first);
	await Promise.resolve();
	assert.equal(calls, 1);
	finish.resolve(1);
	assert.equal(await first, 1);
	finish = Promise.withResolvers<number>();
	assert.equal(await collection.collect(working), 1);
	const second = collection.collect(working, true);
	assert.notStrictEqual(second, first);
	assert.strictEqual(collection.collect(working), second);
	assert.strictEqual(collection.collect(working, true), second);
	finish.resolve(2);
	assert.equal(await second, 2);
	assert.equal(await collection.collect(working), 2);
	assert.equal(calls, 2);
	finish = Promise.withResolvers<number>();
	const failed = collection.collect(working, true);
	finish.reject(new Error("refresh failed"));
	await assert.rejects(failed, /refresh failed/);
	finish = Promise.withResolvers<number>();
	const retry = collection.collect(working);
	finish.resolve(3);
	assert.equal(await retry, 3);
	await collection.close();
	await assert.rejects(collection.collect(working), /shutting down/);
});

const plan = (name: string) => ({ kind: "chunk-plan", planPath: `plans/${name}/ChunkPlan.md` }) as const;

test("retention, refresh and failure are isolated by structural selection", async () => {
	const calls: string[] = [];
	let fail = false;
	const collection = createCollection({
		collect: async (_signal, selection) => {
			assert.equal(selection.kind, "chunk-plan");
			const path = selection.kind === "chunk-plan" ? selection.planPath : "";
			calls.push(path);
			if (fail) throw new Error("plan unavailable");
			return { path, run: calls.length };
		},
	});
	try {
		const a = await collection.collect(plan("a"));
		const b = await collection.collect(plan("b"));
		assert.notDeepEqual(a, b);
		assert.strictEqual(await collection.collect({ ...plan("a") }), a);
		assert.strictEqual(await collection.collect(plan("b")), b);
		fail = true;
		await assert.rejects(collection.collect(plan("a"), true), /plan unavailable/);
		assert.strictEqual(await collection.collect(plan("b")), b);
		fail = false;
		assert.notStrictEqual(await collection.collect(plan("a")), a);
		assert.equal(calls.length, 4);
	} finally {
		await collection.close();
	}
});

test("settled discovery has a finite bound and evicted selections rediscover", async () => {
	let calls = 0;
	const collection = createCollection({ collect: async () => ++calls });
	try {
		const selections = Array.from({ length: 128 }, (_, index) => plan(String(index)));
		const observations: [ReturnType<typeof plan>, number][] = [];
		for (const selection of selections) observations.push([selection, await collection.collect(selection)]);
		const before = calls;
		let rediscovered = false;
		for (const [selection, observation] of observations) {
			if ((await collection.collect(selection)) !== observation) {
				rediscovered = true;
				break;
			}
		}
		assert.equal(rediscovered, true);
		assert.ok(calls > before);
	} finally {
		await collection.close();
	}
});

test("active keys are bounded, shared keys join, and settlement restores admission", async () => {
	const finish = Promise.withResolvers<void>();
	let calls = 0;
	const collection = createCollection({
		collect: async (_signal, selection) => {
			calls++;
			await finish.promise;
			return selection;
		},
	});
	try {
		const first = collection.collect(plan("first"));
		assert.strictEqual(collection.collect(plan("first"), true), first);
		const pending = Array.from({ length: 128 }, (_, index) => collection.collect(plan(`active-${index}`)));
		const outcomes = Promise.allSettled(pending);
		await Promise.resolve();
		assert.ok(calls > 1 && calls < pending.length);
		finish.resolve();
		await first;
		const results = await outcomes;
		assert.ok(results.some((result) => result.status === "rejected" && /capacity/.test(String(result.reason))));
		assert.ok(results.some((result) => result.status === "fulfilled"));
		assert.deepEqual(await collection.collect(plan("after")), plan("after"));
	} finally {
		finish.resolve();
		await collection.close();
	}
});

test("close aborts and joins every active discovery, then rejects admission", async () => {
	const release = Promise.withResolvers<void>();
	const signals: AbortSignal[] = [];
	const collection = createCollection({
		collect: async (signal) => {
			signals.push(signal);
			await release.promise;
			signal.throwIfAborted();
		},
	});
	const pending = [collection.collect(plan("a")), collection.collect(plan("b"))];
	const outcomes = Promise.allSettled(pending);
	await Promise.resolve();
	let closed = false;
	const closing = collection.close().then(() => {
		closed = true;
	});
	assert.equal(signals.length, 2);
	assert.ok(signals.every((signal) => signal.aborted));
	await Promise.resolve();
	assert.equal(closed, false);
	await assert.rejects(collection.collect(plan("c")), /shutting down/);
	release.resolve();
	await closing;
	assert.ok((await outcomes).every((result) => result.status === "rejected"));
});
