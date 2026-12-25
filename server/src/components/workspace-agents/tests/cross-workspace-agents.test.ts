import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createCrossWorkspaceAgents, type WorkspaceAgents } from "../index.ts";

const target = (id: string) => ({ id, name: id, url: `https://${id}.test/` });
const self = target("self");
const peer = target("peer");
const observedAt = new Date(0).toISOString();
const current = { status: "core_unavailable", diagnostic: "No core", observedAt } as const;
const observation = { status: "available", coreId: "shared", agents: [], observedAt } as const;
const options = { signal: new AbortController().signal };
const defaults = { selfUrl: self.url, readWorkspaceAgents: async () => current, inspectTargets: () => [peer] };

test("null, empty and self-only snapshots preserve the local outcome without peer timers", async () => {
	for (const servers of [null, [], [self]]) {
		const service = createCrossWorkspaceAgents({
			...defaults,
			inspectTargets: () => servers,
			setTimeout: () => assert.fail("unexpected timer"),
			fetch: async () => assert.fail("unexpected fetch"),
		});
		assert.deepEqual(await service.readCrossWorkspaceAgents(options), {
			current,
			servers: servers?.map((row) => ({ ...row, status: "available", observation: current, error: null })) ?? null,
		});
	}
});

test("a missing local core doesn't suppress peers; deduplicate URLs, not core IDs, preserving aliases and order", async () => {
	const other = target("other");
	const missing = target("missing");
	const targets = [peer, missing, other, { ...missing, id: "legacy" }, { ...peer, id: "alias" }];
	const urls: string[] = [];
	const service = createCrossWorkspaceAgents({
		...defaults,
		inspectTargets: () => targets.map((row) => ({ ...row, availability: { status: "unreachable" } })),
		fetch: async (url) => {
			urls.push(String(url));
			return String(url).startsWith(missing.url) ? new Response(null, { status: 404 }) : Response.json(observation);
		},
	});
	const result = await service.readCrossWorkspaceAgents(options);
	assert.deepEqual(
		urls,
		[peer, missing, other].map(({ url }) => `${url}api/workspace/agents`),
	);
	const error = result.servers?.[1]?.error;
	assert.ok(error);
	assert.deepEqual(result, {
		current,
		servers: targets.map((row) =>
			row.url === missing.url
				? { ...row, status: "unavailable", observation: null, error }
				: { ...row, status: "available", observation, error: null },
		),
	});
});

test("four workers retain completed results on peer budget expiry without cancelling local discovery", async () => {
	const timers = new Map<() => void, number>();
	const local = Promise.withResolvers<WorkspaceAgents>();
	let localSignal: AbortSignal | undefined;
	let requests = 0;
	const service = createCrossWorkspaceAgents({
		...defaults,
		inspectTargets: () => [self, ...Array.from({ length: 8 }, (_, i) => target(`peer${i}`))],
		readWorkspaceAgents: ({ signal }) => {
			localSignal = signal;
			return local.promise;
		},
		setTimeout(callback, delay) {
			timers.set(callback, delay);
			return callback;
		},
		clearTimeout(handle) {
			timers.delete(handle as () => void);
		},
		fetch: async (_, init) => {
			const signal = init?.signal;
			assert.ok(signal);
			if (++requests === 1) return Response.json(observation);
			return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
		},
	});
	async function expire(delay: number) {
		const timer = Array.from(timers).find(([, ms]) => ms === delay);
		assert.ok(timer);
		timer[0]();
		await setImmediate();
	}
	const pending = service.readCrossWorkspaceAgents(options);
	await setImmediate();
	assert.equal(requests, 5);
	await expire(4000);
	assert.equal(requests, 6);
	await expire(10000);
	assert.equal(timers.size, 0);
	assert.equal(localSignal?.aborted, false);
	local.resolve(current);
	const { servers } = await pending;
	assert.equal(servers?.length, 9);
	assert.equal(servers[0]?.observation, current);
	assert.deepEqual(servers[1]?.observation, observation);
	assert.match(servers[2]?.error ?? "", /timed out/);
	for (const entry of servers.slice(3)) assert.match(entry.error ?? "", /budget/);
	assert.equal(requests, 6);
});

function blocked() {
	const local = Promise.withResolvers<WorkspaceAgents>();
	const remote = Promise.withResolvers<Response>();
	const signals: AbortSignal[] = [];
	const service = createCrossWorkspaceAgents({
		...defaults,
		readWorkspaceAgents: ({ signal }) => {
			signals.push(signal);
			return local.promise;
		},
		fetch: async (_, init) => {
			assert.ok(init?.signal);
			signals.push(init.signal);
			return remote.promise;
		},
	});
	return { service, signals, local, remote };
}

test("disconnect is request-local; close aborts remaining work and drains both branches", async () => {
	const { service, signals, local, remote } = blocked();
	const controller = new AbortController();
	controller.abort();
	await assert.rejects(service.readCrossWorkspaceAgents(controller), /abort/i);
	assert.equal(signals.length, 0);
	const client = new AbortController();
	const first = assert.rejects(service.readCrossWorkspaceAgents(client), /abort/i);
	const second = assert.rejects(service.readCrossWorkspaceAgents(options), /shutting down/);
	client.abort();
	assert.deepEqual(
		signals.map((s) => s.aborted),
		[true, true, false, false],
	);
	const closing = service.close();
	assert.equal(service.close(), closing);
	assert.ok(signals.every((s) => s.aborted));
	await assert.rejects(service.readCrossWorkspaceAgents(options), /shutting down/);
	let closed = false;
	closing.then(() => {
		closed = true;
	});
	remote.resolve(Response.json(observation));
	await setImmediate();
	assert.equal(closed, false);
	local.resolve(current);
	await Promise.all([first, second, closing]);
});

test("unexpected local rejection aborts and drains peers before surfacing the failure", async () => {
	const { service, signals, local, remote } = blocked();
	const failure = new Error("local failure");
	let settled = false;
	const pending = assert.rejects(service.readCrossWorkspaceAgents(options), failure).then(() => {
		settled = true;
	});
	local.reject(failure);
	await setImmediate();
	assert.equal(signals[1]?.aborted, true);
	assert.equal(settled, false);
	remote.reject(new Error("private"));
	await pending;
});
