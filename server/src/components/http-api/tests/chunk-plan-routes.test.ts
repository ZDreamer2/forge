import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import type { ChunkPlanCatalog } from "../../chunk-plans/index.ts";
import { apiError, createChunkPlanRoutes } from "../index.ts";

const requests = {
	run: <T>(work: (signal: AbortSignal, own: <R>(pending: Promise<R>) => Promise<R>) => Promise<T>) =>
		work(new AbortController().signal, (pending) => pending),
};
test("catalog projects captured states, exact identities and HEAD without private data", async () => {
	for (const status of ["none", "unavailable", "unlistable", "available"] as const) {
		const snapshot: ChunkPlanCatalog = {
			status,
			issue: status === "available" || status === "unlistable" ? { id: "42", forgeDirectory: "plans/42-Issue" } : null,
			stale: true,
			entries:
				status === "available"
					? [{ planPath: "plans/42-Issue/10-New/ChunkPlan.md", chunkNumber: "10", name: "New" }]
					: [],
			defaultPlanPath: status === "available" ? "plans/42-Issue/10-New/ChunkPlan.md" : null,
		};
		const routes = createChunkPlanRoutes({
			inspectCurrentIssue: () => ({ status: "none", issue: null, stale: false }),
			catalogRequests: requests,
			listChunkPlans: async () => ({ ...snapshot, secret: "private" }),
		});
		const response = await routes.request("/issues/current/chunk-plans");
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), snapshot);
		const head = await routes.request("/issues/current/chunk-plans", { method: "HEAD" });
		assert.equal(head.status, 200);
		assert.equal(await head.text(), "");
	}
});
test("catalog rejects queries and methods before calling capability and sanitizes operational errors", async () => {
	let reads = 0;
	const routes = createChunkPlanRoutes({
		inspectCurrentIssue: () => ({ status: "none", issue: null, stale: false }),
		catalogRequests: requests,
		listChunkPlans: async () => {
			reads++;
			throw new Error("private filesystem path");
		},
	});
	const app = new Hono();
	app.onError((_error, context) => context.json(apiError("internal_error"), 500));
	app.route("/", routes);
	for (const path of ["/current-issue/chunk-plans"]) {
		for (const method of ["GET", "HEAD", "POST"]) {
			assert.equal((await app.request(path, { method })).status, 404);
		}
	}
	assert.equal((await app.request("/issues/current/chunk-plans?path=secret")).status, 400);
	for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
		const response = await app.request("/issues/current/chunk-plans", { method });
		assert.equal(response.status, 405);
		assert.equal(response.headers.get("allow"), "GET, HEAD");
	}
	assert.equal(reads, 0);
	const failure = await app.request("/issues/current/chunk-plans");
	assert.equal(failure.status, 500);
	assert.deepEqual(await failure.json(), apiError("internal_error"));
	assert.equal(reads, 1);
});
