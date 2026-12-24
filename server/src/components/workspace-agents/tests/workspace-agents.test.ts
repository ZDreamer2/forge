import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createWorkspaceAgents, type HerdrCoreConfig } from "../index.ts";
import { resolveEndpoint } from "../internal/herdr-endpoint.ts";

const herdrCore: HerdrCoreConfig = {
	socket: undefined,
	session: undefined,
	xdgRuntimeDir: undefined,
	stateDirectory: "/state",
};
const root = "/checkout";
const snapshot = { coreId: "core", document: { spaces: [{ id: "s", folder: "/alias", tabs: [] }] }, terminals: [] };
const reader = () => ({ signal: new AbortController().signal });

test("explicit endpoints select one core or fail closed, with a byte limit before connect", async () => {
	const resolve = (override: Partial<HerdrCoreConfig>) =>
		resolveEndpoint({ ...herdrCore, ...override }, 42, async () => true);
	const exact = `/${"я".repeat(51)}`;
	assert.equal(
		await resolveEndpoint({ ...herdrCore, socket: exact, session: "..", xdgRuntimeDir: "relative" }, 42, async () =>
			assert.fail(),
		),
		exact,
	);
	assert.equal(await resolve({}), "/run/user/42/herdr-core/default.sock");
	assert.equal(
		await resolve({ xdgRuntimeDir: "/runtime", session: "  мой проект " }),
		"/runtime/herdr-core/мой проект.sock",
	);
	assert.equal(await resolveEndpoint(herdrCore, 42, async () => false), "/state/herdr-core/default/default.sock");
	assert.equal(await resolve({ socket: "/custom.sock " }), "/custom.sock ");
	for (const socket of ["relative", " ", " /custom.sock", "/bad\0path", `${exact}x`])
		await assert.rejects(resolve({ socket }));
	for (const session of [".", "..", "a/b", "a\\b", "x:y", "bad\nname"]) await assert.rejects(resolve({ session }));
	await assert.rejects(resolve({ xdgRuntimeDir: "relative" }));
	await assert.rejects(resolveEndpoint({ ...herdrCore, stateDirectory: "relative" }, undefined, async () => true));
});

test("readers share one observation, detach independently and cache successful and failed outcomes from completion", async () => {
	let now = 0;
	let reads = 0;
	const ready = Promise.withResolvers<void>();
	const agents = createWorkspaceAgents({
		root,
		herdrCore: { ...herdrCore, socket: "/socket" },
		now: () => now,
		readCore: async (path, signal) => {
			assert.equal(path, "/socket");
			reads++;
			await ready.promise;
			signal.throwIfAborted();
			if (reads === 2) throw new Error("private location");
			return reads === 1 ? snapshot : null;
		},
		realpath: async () => root,
	});
	const read = () => agents.readWorkspaceAgents(reader());
	assert.equal(reads, 0);
	const controller = new AbortController();
	const leaving = agents.readWorkspaceAgents(controller);
	const staying = read();
	controller.abort();
	await assert.rejects(leaving, { name: "AbortError" });
	now = 1500;
	ready.resolve();
	const value = await staying;
	assert.deepEqual(value, { status: "available", agents: [], coreId: "core", observedAt: new Date(now).toISOString() });
	now += 999;
	assert.equal(await read(), value);
	now++;
	const failure = await read();
	assert.equal(failure.status, "core_unavailable");
	assert.doesNotMatch(JSON.stringify(failure), /private location/);
	assert.equal(await read(), failure);
	now += 1000;
	assert.equal((await read()).status, "metadata_unavailable");
	assert.equal(reads, 3);
	await agents.close();
});

test("last disconnect cancels RPC; replacements share a fresh scan only after drainage", async () => {
	const draining = Promise.withResolvers<void>();
	let cancelled = false;
	let reads = 0;
	const agents = createWorkspaceAgents({
		root,
		herdrCore: { ...herdrCore, socket: "/socket" },
		readCore: async (_, signal) => {
			if (++reads === 1) {
				signal.addEventListener("abort", () => {
					cancelled = true;
				});
				await draining.promise;
				signal.throwIfAborted();
			}
			return null;
		},
	});
	const controller = new AbortController();
	const first = agents.readWorkspaceAgents(controller);
	await setImmediate();
	controller.abort();
	await assert.rejects(first, { name: "AbortError" });
	const next = [agents.readWorkspaceAgents(reader()), agents.readWorkspaceAgents(reader())];
	await setImmediate();
	assert.equal(reads, 1);
	assert.equal(cancelled, true);
	draining.resolve();
	assert.deepEqual(
		(await Promise.all(next)).map((value) => value.status),
		["metadata_unavailable", "metadata_unavailable"],
	);
	assert.equal(reads, 2);
	await agents.close();
});

test("budget detaches from realpath, suppresses new scans until late rejection, then recovers without caching timeout", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let reads = 0;
	const stuck = Promise.withResolvers<string>();
	const agents = createWorkspaceAgents({
		root,
		herdrCore: { ...herdrCore, socket: "/socket" },
		readCore: async () => {
			reads++;
			return snapshot;
		},
		realpath: async () => (reads === 1 ? stuck.promise : root),
	});
	const read = () => agents.readWorkspaceAgents(reader());
	const first = read();
	await setImmediate();
	t.mock.timers.tick(3000);
	assert.equal((await first).status, "core_unavailable");
	assert.equal((await read()).status, "core_unavailable");
	assert.equal(reads, 1);
	stuck.reject(new Error("late"));
	await setImmediate();
	assert.equal((await read()).status, "available");
	assert.equal(reads, 2);
	await agents.close();
});

for (const operation of ["isDirectory", "realpath"] as const) {
	test(`shutdown detaches from stalled ${operation} and rejects later reads`, async () => {
		const entered = Promise.withResolvers<void>();
		const agents = createWorkspaceAgents({
			root,
			herdrCore,
			isDirectory: async () => true,
			readCore: async () => snapshot,
			[operation]: async () => {
				entered.resolve();
				return new Promise<never>(() => {});
			},
		});
		const request = agents.readWorkspaceAgents(reader());
		await entered.promise;
		const closing = agents.close();
		assert.equal(agents.close(), closing);
		await assert.rejects(request, /shutting down/);
		await closing;
		await assert.rejects(agents.readWorkspaceAgents(reader()), /shutting down/);
	});
}
