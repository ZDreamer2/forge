import assert from "node:assert/strict";
import { test } from "node:test";
import { apiError, createWorkspaceAgentsRoutes } from "../index.ts";

const local = "/workspace/agents";
const aggregate = "/workspaces/agents";
const observedAt = "2026-03-01T12:00:00.000Z";
const agent = { address: "t1", tabId: "one", tabName: "First", kind: null, state: "working" } as const;
const current = { status: "available", observedAt, coreId: "core", agents: [agent] } as const;
const internal = {
	...current,
	agents: [{ ...agent, labels: {}, argv: ["secret"], cwd: "/private" }],
	socket: "private",
};
const unexpected = async () => assert.fail("Unexpected scan");

for (const path of [local, aggregate]) {
	test(`${path}: GET and HEAD forward only to the requested reader and project public fields`, async () => {
		const peer = {
			id: "one",
			name: "One",
			url: "https://peer/",
			status: "available",
			observation: current,
			error: null,
		} as const;
		const missing = {
			id: "two",
			name: "Two",
			url: "https://two/",
			status: "unavailable",
			observation: null,
			error: "Unavailable",
		} as const;
		for (const method of ["GET", "HEAD"]) {
			const request = new Request(`http://localhost${path}`, { method });
			const reads: AbortSignal[] = [];
			const routes = createWorkspaceAgentsRoutes({
				readWorkspaceAgents:
					path === local
						? async ({ signal }) => {
								reads.push(signal);
								return internal;
							}
						: unexpected,
				readCrossWorkspaceAgents:
					path === aggregate
						? async ({ signal }) => {
								reads.push(signal);
								return {
									current: internal,
									servers: [
										{ ...peer, observation: internal, availability: {} },
										{ ...missing, details: "secret" },
									],
									private: true,
								};
							}
						: unexpected,
			});
			const response = await routes.request(request);
			assert.equal(reads.length, 1);
			assert.equal(reads[0], request.signal);
			assert.equal(response.status, 200);
			assert.equal(response.headers.get("cache-control"), "no-store");
			if (method === "HEAD") assert.equal(await response.text(), "");
			else assert.deepEqual(await response.json(), path === local ? current : { current, servers: [peer, missing] });
		}
	});

	test(`${path}: any parameter or unsupported method short-circuits discovery`, async () => {
		const routes = createWorkspaceAgentsRoutes({
			readWorkspaceAgents: unexpected,
			readCrossWorkspaceAgents: unexpected,
		});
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

	test(`${path}: unexpected failures reach the shared error boundary without exposing socket details`, async () => {
		const failure = new Error("Failure at /private/socket");
		const fail = async () => {
			throw failure;
		};
		const routes = createWorkspaceAgentsRoutes({ readWorkspaceAgents: fail, readCrossWorkspaceAgents: fail });
		routes.onError((error, context) => {
			assert.equal(error, failure);
			return context.json(apiError("internal_error"), 500);
		});
		const response = await routes.request(path);
		assert.equal(response.status, 500);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), apiError("internal_error"));
	});
}

test("unavailable outcomes omit agents, core identity and internal details even without a hub", async () => {
	for (const status of ["core_unavailable", "metadata_unavailable", "no_match", "ambiguous_match"] as const) {
		const expected = { status, observedAt, diagnostic: "Unavailable" };
		const observation = { ...expected, coreId: "secret", agents: [agent], records: ["private"] };
		const routes = createWorkspaceAgentsRoutes({
			readWorkspaceAgents: async () => observation,
			readCrossWorkspaceAgents: async () => ({ current: observation, servers: null }),
		});
		assert.deepEqual(await (await routes.request(local)).json(), expected);
		assert.deepEqual(await (await routes.request(aggregate)).json(), { current: expected, servers: null });
	}
});
