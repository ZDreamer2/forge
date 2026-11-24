import assert from "node:assert/strict";
import { test } from "node:test";
import { createCollection } from "../collection.ts";

test("discovery is shared and retained until refreshed", async () => {
	let calls = 0;
	let finish = Promise.withResolvers<number>();
	const collection = createCollection({
		collect: async () => {
			calls++;
			return finish.promise;
		},
	});
	const first = collection.collect();
	assert.strictEqual(collection.collect(), first);
	await Promise.resolve();
	assert.equal(calls, 1);
	finish.resolve(1);
	assert.equal(await first, 1);
	finish = Promise.withResolvers<number>();
	assert.equal(await collection.collect(), 1);
	const second = collection.collect(true);
	assert.notStrictEqual(second, first);
	assert.strictEqual(collection.collect(), second);
	assert.strictEqual(collection.collect(true), second);
	finish.resolve(2);
	assert.equal(await second, 2);
	assert.equal(await collection.collect(), 2);
	assert.equal(calls, 2);
	finish = Promise.withResolvers<number>();
	const failed = collection.collect(true);
	finish.reject(new Error("refresh failed"));
	await assert.rejects(failed, /refresh failed/);
	finish = Promise.withResolvers<number>();
	const retry = collection.collect();
	finish.resolve(3);
	assert.equal(await retry, 3);
	await collection.close();
	await assert.rejects(collection.collect(), /shutting down/);
});
