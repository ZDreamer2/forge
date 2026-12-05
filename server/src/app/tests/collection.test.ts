import assert from "node:assert/strict";
import { test } from "node:test";
import { GitLabMrError, LocalGitComparisonError } from "../../components/comparison/index.ts";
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

const mr = (iid: number) => ({ kind: "gitlab-mr", repository: ".", iid }) as const;
const local = (commit: string) => ({ kind: "git-commits", repository: ".", mode: "single", commit }) as const;

test("local comparisons retain a valid discovery across failed refresh and replace or invalidate it per selection", async () => {
	const selected = local("main");
	const peer = { kind: "git-commits", repository: ".", mode: "range", base: "main~", head: "main" } as const;
	let outcome: "publish" | "fail" | "invalidate" = "publish";
	const started = Promise.withResolvers<void>();
	const replacement = Promise.withResolvers<void>();
	const collection = createCollection({
		collect: async (_signal, selection, previous) => {
			if (previous && outcome === "fail") {
				started.resolve();
				await replacement.promise;
				throw new LocalGitComparisonError("Requested ref is missing");
			}
			if (outcome === "invalidate") throw new LocalGitComparisonError("Live binding changed", true);
			return { selection };
		},
	});
	try {
		const first = await collection.collect(selected);
		const other = await collection.collect(peer);
		outcome = "fail";
		const refresh = assert.rejects(collection.collect(selected, true), /ref is missing/);
		await started.promise;
		assert.strictEqual(await collection.collect(selected), first);
		replacement.resolve();
		await refresh;
		assert.strictEqual(await collection.collect(selected), first);
		outcome = "publish";
		const second = await collection.collect(selected, true);
		assert.notStrictEqual(second, first);
		assert.strictEqual(await collection.collect(selected), second);
		outcome = "invalidate";
		await assert.rejects(collection.collect(selected, true), /binding changed/);
		await assert.rejects(collection.collect(selected), /binding changed/);
		assert.strictEqual(await collection.collect(peer), other);
	} finally {
		replacement.resolve();
		await collection.close();
	}
});

test("local comparison shares the overall capacity and bypasses the private-storage quota", async () => {
	const collection = createCollection({
		timeoutMs: 100,
		collect: async (signal, selection) => {
			await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
			return selection;
		},
	});
	const requests = [
		...Array.from({ length: 4 }, (_, index) => collection.collect(mr(index + 1))),
		...Array.from({ length: 12 }, (_, index) => collection.collect(local(`branch-${index}`))),
	];
	const outcomes = Promise.allSettled(requests);
	try {
		await assert.rejects(
			collection.collect(local("overflow")),
			(error) => error instanceof LocalGitComparisonError && /capacity/.test(error.message),
		);
		const results = await outcomes;
		for (const [index, result] of results.entries()) {
			assert.equal(result.status, "rejected");
			assert.ok(result.reason instanceof (index < 4 ? GitLabMrError : LocalGitComparisonError));
			assert.match(String(result.reason), /timed out/);
		}
	} finally {
		await collection.close();
	}
});

test("MR refresh keeps ordinary reads on the prior discovery until publication or binding invalidation", async () => {
	const first = { version: 1 };
	const second = { version: 2 };
	const disposed: number[] = [];
	const reading = Promise.withResolvers<void>();
	const refreshing = Promise.withResolvers<void>();
	const publish = Promise.withResolvers<void>();
	const oldRetired = Promise.withResolvers<void>();
	let run = 0;
	const collection = createCollection({
		collect: async (_signal, _selection, previous, invalidatePrevious): Promise<typeof first> => {
			switch (++run) {
				case 1:
					return first;
				case 2:
					assert.strictEqual(previous, first);
					return previous;
				case 3:
					refreshing.resolve();
					await publish.promise;
					return second;
				case 4:
					throw new GitLabMrError("Metadata unavailable");
				default:
					invalidatePrevious?.();
					throw new GitLabMrError("Binding has changed", true);
			}
		},
		retire: async ({ version }) => {
			disposed.push(version);
			if (version === 1) {
				await reading.promise;
				oldRetired.resolve();
			}
		},
	});
	try {
		assert.strictEqual(await collection.collect(mr(1)), first);
		assert.strictEqual(await collection.collect(mr(1), true), first);
		assert.deepEqual(disposed, []);
		const replacement = collection.collect(mr(1), true);
		await refreshing.promise;
		assert.strictEqual(await collection.collect(mr(1)), first);
		assert.strictEqual(collection.collect(mr(1), true), replacement);
		publish.resolve();
		assert.strictEqual(await replacement, second);
		assert.deepEqual(disposed, [1]);
		assert.strictEqual(await collection.collect(mr(1)), second);
		await assert.rejects(collection.collect(mr(1), true), /Metadata unavailable/);
		assert.strictEqual(await collection.collect(mr(1)), second);
		await assert.rejects(collection.collect(mr(1), true), /Binding has changed/);
		assert.deepEqual(disposed, [1, 2]);
		await assert.rejects(collection.collect(mr(1)), /Binding has changed/);
		const closing = collection.close();
		assert.equal(await Promise.race([closing.then(() => true), Promise.resolve(false)]), false);
		reading.resolve();
		await oldRetired.promise;
		await closing;
	} finally {
		publish.resolve();
		reading.resolve();
		await collection.close();
	}
});

test("MR capacity refuses active owners, evicts a settled discovery and retires a late unpublished one", async () => {
	const started = Promise.withResolvers<void>();
	const late = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<void>();
	const disposed: number[] = [];
	const signals: AbortSignal[] = [];
	const collection = createCollection({
		collect: async (signal, selection) => {
			assert.equal(selection.kind, "gitlab-mr");
			signals.push(signal);
			if (selection.iid <= 4) await gate.promise;
			if (selection.iid === 6) {
				started.resolve();
				await late.promise;
			}
			return selection.iid;
		},
		retire: async (value) => {
			disposed.push(value);
		},
	});
	const pending = [1, 2, 3, 4].map((iid) => collection.collect(mr(iid)));
	try {
		await assert.rejects(collection.collect(mr(5)), GitLabMrError);
		gate.resolve();
		assert.deepEqual(await Promise.all(pending), [1, 2, 3, 4]);
		assert.equal(await collection.collect(mr(5)), 5);
		assert.deepEqual(disposed, [1]);
		const unpublished = assert.rejects(collection.collect(mr(6)), /shutting down/);
		await started.promise;
		const closing = collection.close();
		assert.equal(signals.at(-1)?.aborted, true);
		late.resolve();
		await unpublished;
		await closing;
		assert.deepEqual(disposed.toSorted(), [1, 2, 3, 4, 5, 6]);
	} finally {
		gate.resolve();
		late.resolve();
		await collection.close();
	}
});

test("an MR candidate that returns after timeout is retired instead of retained", async () => {
	const completed = Promise.withResolvers<void>();
	const disposed: number[] = [];
	let runs = 0;
	const collection = createCollection({
		timeoutMs: 20,
		collect: async (signal) => {
			if (++runs === 1) {
				await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
				completed.resolve();
			}
			return runs;
		},
		retire: async (value) => {
			disposed.push(value);
		},
	});
	try {
		const pending = assert.rejects(collection.collect(mr(1)), GitLabMrError);
		await completed.promise;
		await pending;
		assert.deepEqual(disposed, [1]);
		assert.equal(await collection.collect(mr(1)), 2);
	} finally {
		await collection.close();
	}
});
