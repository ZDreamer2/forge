import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchPeerAgents } from "../internal/fetch-peer-agents.ts";

const observedAt = "2026-03-01T12:00:00.000Z";
const agent = { address: "t1", tabId: "one", tabName: "First", kind: null, state: "working" };
const available = { status: "available", observedAt, coreId: "core", agents: [agent] };
const missing = { status: "no_match", observedAt, diagnostic: "No matching space" };

async function read(value: unknown) {
	const requests: string[] = [];
	const result = await fetchPeerAgents("https://peer.test/base/", new AbortController().signal, {
		fetch: async (url) => {
			requests.push(String(url));
			return value instanceof Response ? value : Response.json(value);
		},
		setTimeout: globalThis.setTimeout,
		clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
	});
	assert.deepEqual(requests, ["https://peer.test/base/api/workspace/agents"]);
	return result;
}

test("reconstructs public fields in peer order and keeps Herdr outcomes distinct from peer failures", async () => {
	const agents = ["idle", "working", "blocked", "done", "error"].map((state, index) => ({
		...agent,
		state,
		address: String(index),
		kind: index ? "Pi" : null,
	}));
	assert.deepEqual(
		await read({ ...available, agents: agents.map((item) => ({ ...item, argv: [] })), socket: "private" }),
		{
			status: "available",
			observation: { ...available, agents },
			error: null,
		},
	);
	for (const status of ["core_unavailable", "metadata_unavailable", "no_match", "ambiguous_match"]) {
		assert.deepEqual(await read({ ...missing, status, agents, coreId: "private" }), {
			status: "available",
			observation: { ...missing, status },
			error: null,
		});
	}
});

const incompatible = { status: "unavailable", observation: null, error: "Incompatible peer agent response" };

test("rejects malformed, ambiguous or unsafe observations without echoing peer fields", async () => {
	for (const value of [
		null,
		[],
		{ ...missing, status: "constructor" },
		{ ...missing, status: "unknown" },
		{ ...missing, observedAt: "invalid" },
		{ ...available, observedAt: "2026-03-01T12:00:00Z" },
		{ ...missing, diagnostic: " " },
		{ ...missing, diagnostic: "x".repeat(321) },
		{ ...missing, diagnostic: "a\nb" },
		{ ...available, coreId: "\ud800" },
		{ ...available, agents: {} },
		{ ...available, agents: [agent, agent] },
		{ ...available, agents: [null] },
	])
		assert.deepEqual(await read(value), incompatible);
	for (const fields of [
		{ address: "host/remote" },
		{ address: "" },
		{ tabId: "a\0b" },
		{ tabName: "\ud800" },
		{ tabName: "\n" },
		{ tabName: "x".repeat(129) },
		{ kind: " " },
		{ kind: "x".repeat(129) },
		{ kind: undefined },
		{ state: "live" },
	])
		assert.deepEqual(await read({ ...available, agents: [{ ...agent, ...fields }] }), incompatible);
});

test("agent count and decoded byte bounds are independent; HTTP failure never relays the body", async () => {
	const agents = Array.from({ length: 1025 }, (_, i) => ({ ...agent, address: String(i) }));
	assert.ok(Buffer.byteLength(JSON.stringify({ ...available, agents })) < 256 * 1024);
	assert.deepEqual(await read({ ...available, agents }), incompatible);
	agents.pop();
	assert.equal((await read({ ...available, agents })).status, "available");
	assert.equal(
		(await read({ ...available, padding: "x".repeat(256 * 1024) })).error,
		"Peer agent response exceeds 256 KiB",
	);
	const result = await read(Response.json({ secret: "private" }, { status: 404 }));
	assert.equal(result.status, "unavailable");
	assert.doesNotMatch(result.error, /secret|private/);
});
