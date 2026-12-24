import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { CurrentIssueContext } from "../../current-issue/index.ts";
import { createWorkspaceSummaries, type OutgoingCommits } from "../index.ts";

const outgoingCommits: OutgoingCommits = { observedAt: "2026-03-01T12:00:00.000Z", max: 0, repositories: [] };
const currentIssue = { status: "none", issue: null, stale: false } as const;
const target = (id: string) => ({ id, name: id, url: `https://${id}.test/` });
const self = target("self");
const options = { refresh: false, signal: new AbortController().signal };
const defaults = {
	selfUrl: self.url,
	inspectCurrentIssue: () => currentIssue,
	readOutgoingCommits: async () => outgoingCommits,
};

test("no snapshot, empty and self-only snapshots need no peer work or timers", async () => {
	for (const servers of [null, [], [self]]) {
		const service = createWorkspaceSummaries({
			...defaults,
			inspectTargets: () => servers,
			fetch: async () => assert.fail("unexpected fetch"),
			setTimeout: () => assert.fail("unexpected timer"),
		});
		const { current, servers: entries } = await service.readWorkspaceSummaries(options);
		assert.deepEqual(current, { currentIssue, outgoingCommits });
		assert.deepEqual(
			entries,
			servers?.map((server) => ({ ...server, status: "available", summary: current, error: null })) ?? null,
		);
	}
});

test("snapshot order and aliases survive deduplication; issue is captured after the slowest peer", async () => {
	const peer = target("peer");
	const alias = { ...peer, id: "alias" };
	const response = Promise.withResolvers<Response>();
	const urls: string[] = [];
	let issue: CurrentIssueContext = currentIssue;
	const service = createWorkspaceSummaries({
		...defaults,
		inspectTargets: () => [{ ...peer, availability: { status: "unavailable" } }, self, alias],
		inspectCurrentIssue: () => issue,
		fetch: async (url) => {
			urls.push(String(url));
			return response.promise;
		},
	});
	const pending = service.readWorkspaceSummaries(options);
	await setImmediate();
	issue = { status: "unavailable", issue: null, stale: true };
	const summary = { currentIssue, outgoingCommits };
	response.resolve(Response.json(summary));
	const { current, servers } = await pending;
	assert.deepEqual(urls, [`${peer.url}api/workspace/summary`]);
	assert.deepEqual(current.currentIssue, issue);
	assert.equal(servers?.[1]?.summary, current);
	assert.deepEqual(
		servers,
		[peer, self, alias].map((server) => ({
			...server,
			status: "available",
			summary: server === self ? current : summary,
			error: null,
		})),
	);
});

test("four workers preserve completed results and timeouts on budget expiry without aborting local refresh", async () => {
	const timers = new Map<() => void, number>();
	const local = Promise.withResolvers<OutgoingCommits>();
	const requests: AbortSignal[] = [];
	let localSignal: AbortSignal | undefined;
	const service = createWorkspaceSummaries({
		...defaults,
		inspectTargets: () => Array.from({ length: 8 }, (_, i) => target(`peer${i}`)),
		readOutgoingCommits: async ({ refresh, signal }) => {
			assert.equal(refresh, true);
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
			requests.push(signal);
			if (requests.length === 1) return Response.json({ currentIssue, outgoingCommits });
			return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
		},
	});
	function expire(delay: number) {
		const timer = Array.from(timers).find(([, ms]) => ms === delay);
		assert.ok(timer);
		timer[0]();
	}
	const pending = service.readWorkspaceSummaries({ ...options, refresh: true });
	await setImmediate();
	assert.equal(requests.length, 5);
	expire(6000);
	await setImmediate();
	assert.equal(requests.length, 6);
	expire(15000);
	await setImmediate();
	assert.equal(timers.size, 0);
	assert.equal(localSignal?.aborted, false);
	local.resolve(outgoingCommits);
	const { servers } = await pending;
	assert.equal(servers?.[0]?.status, "available");
	assert.match(servers?.[1]?.error ?? "", /deadline|timed out|timeout/i);
	assert.equal(servers?.length, 8);
	for (const entry of servers.slice(2)) assert.match(entry.error ?? "", /budget/);
	assert.equal(requests.length, 6);
});

function blocked() {
	const waits: {
		signal: AbortSignal;
		local: PromiseWithResolvers<OutgoingCommits>;
		remote: PromiseWithResolvers<Response>;
		peer: AbortSignal;
	}[] = [];
	const locals: { signal: AbortSignal; local: PromiseWithResolvers<OutgoingCommits> }[] = [];
	const service = createWorkspaceSummaries({
		...defaults,
		inspectTargets: () => [target("peer")],
		readOutgoingCommits: ({ signal }) => {
			const local = Promise.withResolvers<OutgoingCommits>();
			locals.push({ local, signal });
			return local.promise;
		},
		fetch: async (_, init) => {
			const remote = Promise.withResolvers<Response>();
			const pair = locals.shift();
			assert.ok(pair && init?.signal);
			waits.push({ ...pair, remote, peer: init.signal });
			return remote.promise;
		},
	});
	return { ...service, waits };
}

test("local failure aborts and drains the peer before propagating", async () => {
	const service = blocked();
	const pending = service.readWorkspaceSummaries(options);
	const [run] = service.waits;
	assert.ok(run);
	run.local.reject(new Error("local failure"));
	await setImmediate();
	assert.ok(run.peer.aborted);
	run.remote.reject(run.peer.reason);
	await assert.rejects(pending, /local failure/);
});

test("disconnect affects only one run; shutdown stops admission and drains both branches", async () => {
	const service = blocked();
	const client = new AbortController();
	const first = service.readWorkspaceSummaries({ ...options, signal: client.signal });
	const second = service.readWorkspaceSummaries(options);
	const [a, b] = service.waits;
	assert.ok(a && b);
	client.abort();
	assert.ok(a.signal.aborted && a.peer.aborted);
	assert.ok(!b.signal.aborted && !b.peer.aborted);
	a.local.resolve(outgoingCommits);
	a.remote.reject(a.peer.reason);
	await assert.rejects(first, { name: "AbortError" });
	const closed = service.close();
	assert.equal(service.close(), closed);
	assert.ok(b.signal.aborted && b.peer.aborted);
	await assert.rejects(service.readWorkspaceSummaries(options), /shutting down/);
	let drained = false;
	void closed.then(() => {
		drained = true;
	});
	await setImmediate();
	assert.equal(drained, false);
	b.remote.reject(b.peer.reason);
	await setImmediate();
	assert.equal(drained, false);
	b.local.resolve(outgoingCommits);
	await assert.rejects(second, /shutting down/);
	await closed;
});
