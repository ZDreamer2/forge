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
const unexpected = async () => assert.fail("Unexpected agent operation");
const noReads = { readWorkspaceAgents: unexpected, readCrossWorkspaceAgents: unexpected };
const send = `${local}/send`;
const input = { coreId: "core", address: "t1", text: " Привет\n🌍 " };
const post = {
	method: "POST",
	headers: { "content-type": "application/json; charset=utf-8" },
	body: JSON.stringify(input),
};

const maxBody = post.body + " ".repeat(512 * 1024 - Buffer.byteLength(post.body));

test("send forwards only the input and caller signal, projecting each outcome", async () => {
	for (const expected of [
		{ status: "accepted", coreId: "core", address: "t1", tabName: "Renamed" },
		{ status: "rejected", reason: "blocked", diagnostic: "Blocked" },
		{ status: "uncertain", diagnostic: "Check the terminal" },
	] as const) {
		const request = new Request(`http://localhost${send}`, { ...post, body: maxBody });
		const calls: { body: unknown; signal: AbortSignal }[] = [];
		const routes = createWorkspaceAgentsRoutes({
			...noReads,
			sendWorkspaceAgentMessage: async (body, signal) => {
				calls.push({ body, signal });
				return { ...expected, text: input.text, turn: 123, started: false, error: "/private/socket" };
			},
		});
		const response = await routes.request(request);
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.signal, request.signal);
		assert.deepEqual(calls[0]?.body, input);
		assert.deepEqual(await response.json(), expected);
	}
});

test("send rejects unsupported methods and malformed requests before submission", async () => {
	const routes = createWorkspaceAgentsRoutes({ ...noReads, sendWorkspaceAgentMessage: unexpected });
	for (const method of ["GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
		const response = await routes.request(send, { method });
		assert.equal(response.status, 405);
		assert.equal(response.headers.get("allow"), "POST");
		assert.equal(response.headers.get("cache-control"), "no-store");
		if (method === "HEAD") assert.equal(await response.text(), "");
		else assert.deepEqual(await response.json(), apiError("method_not_allowed"));
	}
	const invalid = [
		"",
		"{",
		"null",
		"[]",
		"{}",
		JSON.stringify({ ...input, force: true }),
		JSON.stringify({ ...input, coreId: 1 }),
		JSON.stringify({ ...input, address: null }),
		JSON.stringify({ ...input, text: [] }),
		JSON.stringify({ ...input, text: undefined }),
		`${maxBody} `,
	];
	for (const request of [
		routes.request(`${send}?force`, post),
		routes.request(send, { ...post, headers: {} }),
		routes.request(send, { ...post, headers: { "content-type": "text/plain" } }),
		...invalid.map((body) => routes.request(send, { ...post, body })),
	]) {
		const response = await request;
		assert.equal(response.status, 400);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), apiError("invalid_request"));
	}
});

test("send maps domain validation to 400 and delegates unexpected failures to the shared boundary", async () => {
	const failure = new Error("Failure at /private/socket");
	let calls = 0;
	const routes = createWorkspaceAgentsRoutes({
		...noReads,
		sendWorkspaceAgentMessage: async () => {
			if (++calls === 1) return { status: "invalid_input" };
			throw failure;
		},
	});
	routes.onError((error, context) => {
		assert.equal(error, failure);
		return context.json(apiError("internal_error"), 500);
	});
	for (const [status, code] of [
		[400, "invalid_request"],
		[500, "internal_error"],
	] as const) {
		const response = await routes.request(send, post);
		assert.equal(response.status, status);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), apiError(code));
	}
	assert.equal(calls, 2);
});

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
				sendWorkspaceAgentMessage: unexpected,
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
			...noReads,
			sendWorkspaceAgentMessage: unexpected,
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
		const routes = createWorkspaceAgentsRoutes({
			readWorkspaceAgents: fail,
			readCrossWorkspaceAgents: fail,
			sendWorkspaceAgentMessage: unexpected,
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
}

test("unavailable outcomes omit agents, core identity and internal details even without a hub", async () => {
	for (const status of ["core_unavailable", "metadata_unavailable", "no_match", "ambiguous_match"] as const) {
		const expected = { status, observedAt, diagnostic: "Unavailable" };
		const observation = { ...expected, coreId: "secret", agents: [agent], records: ["private"] };
		const routes = createWorkspaceAgentsRoutes({
			sendWorkspaceAgentMessage: unexpected,
			readWorkspaceAgents: async () => observation,
			readCrossWorkspaceAgents: async () => ({ current: observation, servers: null }),
		});
		assert.deepEqual(await (await routes.request(local)).json(), expected);
		assert.deepEqual(await (await routes.request(aggregate)).json(), { current: expected, servers: null });
	}
});
