import assert from "node:assert/strict";
import { test } from "node:test";
import type { CurrentIssueContext } from "../../current-issue/index.ts";
import { apiError, createWorkspaceSummaryRoutes } from "../index.ts";

const path = "/workspace/summary";
const observedAt = "2026-03-01T12:00:00.000Z";

test("summary reads the live issue after Git settles and exposes only the active variant fields", async () => {
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let issue: CurrentIssueContext = { status: "none", issue: null, stale: false };
	const available = { path: ".", status: "available", count: 2, base: "upstream" } as const;
	const unavailable = { path: "nested", status: "unavailable", reason: "no_base" } as const;
	const request = new Request(`http://localhost${path}`);
	const routes = createWorkspaceSummaryRoutes({
		inspectCurrentIssue: () => ({ ...issue, privatePath: "/private" }),
		readOutgoingCommits: async ({ refresh, signal }) => {
			started.resolve();
			assert.equal(refresh, false);
			assert.equal(signal, request.signal);
			await release.promise;
			return {
				observedAt,
				max: 2,
				root: "/private",
				repositories: [
					{ ...available, reason: "unavailable", gitRoot: "/private" },
					{ ...unavailable, count: 99, base: "origin-main" },
				],
			};
		},
	});
	const pending = routes.request(request);
	await started.promise;
	const selected = { id: "42", forgeDirectory: "plans/42-Issue", secret: "private" };
	issue = { status: "selected", issue: selected, stale: true };
	release.resolve();
	const response = await pending;
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.deepEqual(await response.json(), {
		currentIssue: { status: "selected", issue: { id: "42", forgeDirectory: "plans/42-Issue" }, stale: true },
		outgoingCommits: { observedAt, max: 2, repositories: [available, unavailable] },
	});
});

test("GET and bodyless HEAD forward the explicit refresh flag", async () => {
	const refreshes: boolean[] = [];
	const routes = createWorkspaceSummaryRoutes({
		inspectCurrentIssue: () => ({ status: "none", issue: null, stale: false }),
		readOutgoingCommits: async ({ refresh }) => {
			refreshes.push(refresh);
			return { observedAt, max: 0, repositories: [] };
		},
	});
	for (const method of ["GET", "HEAD"]) {
		for (const query of ["", "?refresh=1"]) {
			const response = await routes.request(path + query, { method });
			assert.equal(response.status, 200);
			assert.equal(response.headers.get("cache-control"), "no-store");
			if (method === "HEAD") assert.equal(await response.text(), "");
		}
	}
	assert.deepEqual(refreshes, [false, true, false, true]);
});

test("invalid queries and unsupported methods short-circuit both reads", async () => {
	const routes = createWorkspaceSummaryRoutes({
		inspectCurrentIssue: () => assert.fail("Unexpected issue read"),
		readOutgoingCommits: async () => assert.fail("Unexpected Git read"),
	});
	for (const query of [
		"refresh",
		"refresh=",
		"refresh=0",
		"refresh=true",
		"refresh=01",
		"other=1",
		"refresh=1&other=1",
		"refresh=1&refresh=1",
	]) {
		for (const method of ["GET", "HEAD"]) {
			const response = await routes.request(`${path}?${query}`, { method });
			assert.equal(response.status, 400, query);
			assert.equal(response.headers.get("cache-control"), "no-store");
			if (method === "GET") assert.deepEqual(await response.json(), apiError("invalid_request"));
			else assert.equal(await response.text(), "");
		}
	}
	for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
		const response = await routes.request(path, { method });
		assert.equal(response.status, 405);
		assert.equal(response.headers.get("allow"), "GET, HEAD");
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), apiError("method_not_allowed"));
	}
});

test("unexpected failures reach the shared error boundary without exposing Git details", async () => {
	const failure = new Error("Git failed in /private");
	const routes = createWorkspaceSummaryRoutes({
		inspectCurrentIssue: () => assert.fail("Unexpected issue read"),
		readOutgoingCommits: async () => {
			throw failure;
		},
	});
	routes.onError((error, context) => {
		assert.equal(error, failure);
		return context.json(apiError("internal_error"), 500);
	});
	const response = await routes.request(path);
	assert.equal(response.status, 500);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.deepEqual(await response.json(), apiError("internal_error"));
});
