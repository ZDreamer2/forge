import assert from "node:assert/strict";
import { once } from "node:events";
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

const message = { coreId: "core", address: "t1", text: "private" };
const recipient = {
	coreId: "core",
	document: {
		spaces: [
			{
				id: "s",
				folder: "/alias",
				tabs: [{ id: "a", name: "Fresh", root: { type: "block", content: { terminal: "t1" } } }],
			},
		],
	},
	terminals: [{ address: "t1", state: "live", labels: {}, status: { state: "blocked" } }],
};

test("validate before I/O, recheck local membership and leave the warm discovery cache untouched", async () => {
	let calls = 0;
	let writes = 0;
	const agents = createWorkspaceAgents({
		root,
		herdrCore,
		isDirectory: async () => {
			calls++;
			return true;
		},
		readCore: async () => snapshot,
		realpath: async () => root,
		now: () => 0,
		sendCore: async (_, signal, input, verify, dispatch) => {
			if (!(await verify(recipient, signal))) return "ineligible";
			dispatch();
			writes++;
			if (input.text === "private") throw new Error("private");
			return "accepted";
		},
	});
	const send = (patch: Partial<typeof message>) =>
		agents.sendWorkspaceAgentMessage({ ...message, ...patch }, reader().signal);
	const limit = "я".repeat(128 * 1024);
	for (const patch of [
		{ coreId: " " },
		{ address: "remote/t1" },
		{ address: "t\n1" },
		...["\n ", "x\0", "\ud800", `${limit}a`].map((text) => ({ text })),
	]) {
		assert.deepEqual(await send(patch), { status: "invalid_input" });
	}
	assert.equal(calls, 0);
	const cached = await agents.readWorkspaceAgents(reader());
	assert.deepEqual(await send({ text: limit }), {
		status: "accepted",
		coreId: "core",
		address: "t1",
		tabName: "Fresh",
	});
	assert.partialDeepStrictEqual(await send({ address: "t2" }), { status: "rejected", reason: "recipient_unavailable" });
	const failed = await send({});
	assert.equal(failed.status, "uncertain");
	assert.doesNotMatch(JSON.stringify(failed), /private/);
	assert.equal(writes, 2);
	assert.equal(await agents.readWorkspaceAgents(reader()), cached);
	await agents.close();
});

test("dispatch replaces the preflight timer; caller cancellation and shutdown drain independent sends", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const draining = Promise.withResolvers<void>();
	const signals: AbortSignal[] = [];
	const agents = createWorkspaceAgents({
		root,
		herdrCore: { ...herdrCore, socket: "/core" },
		realpath: async () => root,
		sendCore: async (_, signal, input, verify, dispatch) => {
			if (!(await verify(recipient, signal))) return "ineligible";
			dispatch();
			signals.push(signal);
			await once(signal, "abort");
			if (input.text === "drain") await draining.promise;
			throw signal.reason;
		},
	});
	const caller = new AbortController();
	const cancelled = agents.sendWorkspaceAgentMessage(message, caller.signal);
	const expired = agents.sendWorkspaceAgentMessage(message, t.signal);
	await setImmediate();
	caller.abort(new Error("gone"));
	await assert.rejects(cancelled, { name: "AbortError" });
	t.mock.timers.tick(74_999);
	assert.deepEqual(
		signals.map((signal) => signal.aborted),
		[true, false],
	);
	t.mock.timers.tick(1);
	assert.equal((await expired).status, "uncertain");
	const held = agents.sendWorkspaceAgentMessage({ ...message, text: "drain" }, t.signal);
	await setImmediate();
	let closed = false;
	const closing = agents.close().then(() => {
		closed = true;
	});
	await assert.rejects(agents.sendWorkspaceAgentMessage(message, t.signal), /shutting down/);
	await setImmediate();
	assert.equal(signals[2]?.aborted, true);
	assert.equal(closed, false);
	draining.resolve();
	await assert.rejects(held, /shutting down/);
	await closing;
});

for (const operation of ["isDirectory", "realpath"] as const) {
	test(`abandoned send ${operation} suppresses new work until late settlement`, async (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		let stats = 0;
		let paths = 0;
		const stuck = Promise.withResolvers<never>();
		const release = Promise.withResolvers<void>();
		const agents = createWorkspaceAgents({
			root,
			herdrCore,
			isDirectory: async () => (++stats === 1 && operation === "isDirectory" ? stuck.promise : true),
			realpath: async () => (++paths === 1 && operation === "realpath" ? stuck.promise : root),
			now: () => 0,
			readCore: async () => {
				await release.promise;
				return snapshot;
			},
			sendCore: async (_, signal, input, verify, dispatch) => {
				if (input.text === "held") await release.promise;
				if (!(await verify(recipient, signal))) return "ineligible";
				dispatch();
				return "accepted";
			},
		});
		const send = (text = "ok") => agents.sendWorkspaceAgentMessage({ ...message, text }, t.signal);
		const first = send();
		await setImmediate();
		t.mock.timers.tick(100);
		const held = send("held");
		const scanning = agents.readWorkspaceAgents(reader());
		assert.equal((await send()).status, "accepted");
		const before = [stats, paths];
		t.mock.timers.tick(2900);
		const rejection = { status: "rejected", reason: "core_unavailable" };
		assert.partialDeepStrictEqual(await first, rejection);
		release.resolve();
		assert.partialDeepStrictEqual(await held, rejection);
		assert.equal((await scanning).status, "core_unavailable");
		assert.partialDeepStrictEqual(await send(), rejection);
		assert.equal((await agents.readWorkspaceAgents(reader())).status, "core_unavailable");
		assert.deepEqual([stats, paths], before);
		stuck.reject(new Error("late"));
		await setImmediate();
		assert.equal((await agents.readWorkspaceAgents(reader())).status, "available");
		assert.equal((await send()).status, "accepted");
		await agents.close();
	});
	test(`shutdown detaches from stalled ${operation} and rejects later reads`, async () => {
		const entered = Promise.withResolvers<void>();
		const agents = createWorkspaceAgents({
			root,
			herdrCore,
			isDirectory: async () => true,
			readCore: async () => snapshot,
			sendCore: async (_, signal, _input, verify) => {
				await verify(recipient, signal);
				return "ineligible";
			},
			[operation]: async () => {
				entered.resolve();
				return new Promise<never>(() => {});
			},
		});
		const request = agents.readWorkspaceAgents(reader());
		const send = agents.sendWorkspaceAgentMessage(message, reader().signal);
		await entered.promise;
		await setImmediate();
		const closing = agents.close();
		assert.equal(agents.close(), closing);
		await assert.rejects(request, /shutting down/);
		await assert.rejects(send, /shutting down/);
		await closing;
		await assert.rejects(agents.readWorkspaceAgents(reader()), /shutting down/);
	});
}
