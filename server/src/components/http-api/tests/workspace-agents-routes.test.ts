import assert from "node:assert/strict";
import { test } from "node:test";
import { apiError, createWorkspaceAgentsRoutes } from "../index.ts";

const path = "/workspace/agents";
const observedAt = "2026-03-01T12:00:00.000Z";
const agent = { address: "t1", tabId: "one", tabName: "First", kind: null, state: "working" } as const;

test("GET and HEAD forward the caller signal and project only public agent fields", async () => {
	for (const method of ["GET", "HEAD"]) {
		const request = new Request(`http://localhost${path}`, { method });
		let reads = 0;
		const routes = createWorkspaceAgentsRoutes({
			readWorkspaceAgents: async ({ signal }) => {
				reads++;
				assert.equal(signal, request.signal);
				return {
					status: "available",
					observedAt,
					coreId: "core",
					agents: [{ ...agent, labels: {}, argv: ["secret"], cwd: "/private" }],
					diagnostic: "private",
					socket: "/private/socket",
				};
			},
		});
		const response = await routes.request(request);
		assert.equal(reads, 1);
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		if (method === "HEAD") assert.equal(await response.text(), "");
		else assert.deepEqual(await response.json(), { status: "available", observedAt, coreId: "core", agents: [agent] });
	}
});

test("unavailable outcomes omit agents, core identity and internal details", async () => {
	for (const status of ["core_unavailable", "metadata_unavailable", "no_match", "ambiguous_match"] as const) {
		const expected = { status, observedAt, diagnostic: "Unavailable" };
		const routes = createWorkspaceAgentsRoutes({
			readWorkspaceAgents: async () => ({ ...expected, coreId: "secret", agents: [agent], records: ["private"] }),
		});
		const response = await routes.request(path);
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), expected);
	}
});

test("any parameter or unsupported method short-circuits discovery", async () => {
	const routes = createWorkspaceAgentsRoutes({ readWorkspaceAgents: async () => assert.fail("Unexpected scan") });
	for (const query of ["refresh=1", "other", "=1", "other=&other="]) {
		for (const method of ["GET", "HEAD"]) {
			const response = await routes.request(`${path}?${query}`, { method });
			assert.equal(response.status, 400);
			assert.equal(response.headers.get("cache-control"), "no-store");
			if (method === "HEAD") assert.equal(await response.text(), "");
			else assert.deepEqual(await response.json(), apiError("invalid_request"));
		}
	}
	for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
		const response = await routes.request(path, { method });
		assert.equal(response.status, 405);
		assert.equal(response.headers.get("allow"), "GET, HEAD");
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), apiError("method_not_allowed"));
	}
});

test("unexpected failures reach the shared error boundary without exposing socket details", async () => {
	const failure = new Error("Failure at /private/socket");
	const routes = createWorkspaceAgentsRoutes({
		readWorkspaceAgents: async () => {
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
