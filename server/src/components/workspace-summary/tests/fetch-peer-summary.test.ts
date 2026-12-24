import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { fetchPeerSummary, type PeerDependencies, type PeerResult } from "../internal/fetch-peer-summary.ts";

const io: PeerDependencies = {
	fetch: globalThis.fetch,
	setTimeout: (callback, delay) => setTimeout(callback, delay),
	clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
const url = "http://127.0.0.1/";
const issue = { id: "42", forgeDirectory: "plans/42-task" };
const currentIssue = { status: "selected", issue, stale: false };
const available = { path: "client", status: "available", count: 3, base: "upstream" };
const unavailable = { path: "server", status: "unavailable", reason: "no_base" };
const observedAt = "2026-01-01T00:00:00.000Z";
const outgoingCommits = { observedAt, max: 3, repositories: [available, unavailable] };
const summary = { currentIssue, outgoingCommits };

function parse(payload: unknown) {
	return fetchPeerSummary(url, new AbortController().signal, { ...io, fetch: async () => Response.json(payload) });
}

function failed(result: PeerResult, pattern: RegExp) {
	assert.equal(result.status, "unavailable");
	assert.equal(result.summary, null);
	assert.match(result.error, pattern);
	assert.ok(result.error.length <= 320);
	assert.doesNotMatch(result.error, /secret/);
}

test("reconstructs known fields and preserves partial results and independent issue staleness", async () => {
	const extra = { secret: true };
	assert.deepEqual(
		await parse({
			extra,
			currentIssue: { ...currentIssue, extra, issue: { ...issue, extra } },
			outgoingCommits: {
				...outgoingCommits,
				extra,
				repositories: [
					{ ...available, extra },
					{ ...unavailable, extra },
				],
			},
		}),
		{ status: "available", summary, error: null },
	);
	for (const context of [
		{ status: "none", issue: null, stale: false },
		{ status: "none", issue: null, stale: true },
		{ status: "unavailable", issue: null, stale: true },
		{ ...currentIssue, stale: true, issue: { id: null, forgeDirectory: "." } },
		{ ...currentIssue, issue: { id: null, forgeDirectory: "/outside/plans" } },
	]) {
		const payload = { ...summary, currentIssue: context };
		assert.deepEqual((await parse(payload)).summary, payload);
	}
	for (const observation of [
		{ observedAt, max: 0, repositories: [] },
		{ observedAt, max: null, repositories: [unavailable] },
		{ observedAt, max: 0, repositories: [{ ...available, count: 0 }] },
		{
			observedAt,
			max: 3,
			repositories: [
				...["origin-head", "origin-main", "origin-master", "upstream"].map((base, count) => ({
					...available,
					base,
					count,
					path: base,
				})),
				...["unavailable", "broken_upstream", "unborn_head", "no_base"].map((reason) => ({
					...unavailable,
					reason,
					path: reason,
				})),
			],
		},
	]) {
		const payload = { ...summary, outgoingCommits: observation };
		assert.deepEqual((await parse(payload)).summary, payload);
	}
});

test("rejects malformed or contradictory issue contexts", async () => {
	for (const context of [
		null,
		{},
		{ ...currentIssue, status: "secret" },
		{ ...currentIssue, issue: null },
		{ ...currentIssue, stale: 0 },
		{ ...currentIssue, status: "none" },
		{ ...currentIssue, status: "unavailable", stale: true },
		{ status: "unavailable", issue: null, stale: false },
		{ status: "none", stale: false },
	])
		failed(await parse({ ...summary, currentIssue: context }), /incompatible/);
	for (const key of ["id", "forgeDirectory"]) {
		for (const value of [undefined, 42, "", "  ", "x\0y", ...(key === "forgeDirectory" ? [null] : [])]) {
			failed(
				await parse({ ...summary, currentIssue: { ...currentIssue, issue: { ...issue, [key]: value } } }),
				/incompatible/,
			);
		}
	}
});

test("rejects invalid observations, duplicated paths, unsafe counts and inconsistent maxima", async () => {
	for (const payload of [null, [], {}, { currentIssue }, { outgoingCommits }])
		failed(await parse(payload), /incompatible/);
	for (const patch of [
		{ observedAt: null },
		{ observedAt: "invalid" },
		{ observedAt: "2026-01-01T00:00:00Z" },
		{ observedAt: "2026-02-30T00:00:00.000Z" },
		{ max: null },
		{ max: 4 },
		{ max: "3" },
		{ repositories: null },
		{ repositories: [], max: null },
		{ repositories: [unavailable], max: 0 },
		{ repositories: [available, { ...unavailable, path: available.path }] },
		{ repositories: [available, null] },
		{ repositories: [available, { ...unavailable, status: "other" }] },
		{ repositories: [available, { ...unavailable, reason: "secret" }] },
		{ repositories: [{ ...available, base: "secret" }] },
		...["", null, undefined, "bad\0path"].map((path) => ({ repositories: [{ ...available, path }] })),
		...[-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "3", undefined].map((count) => ({
			repositories: [{ ...available, count }],
			max: count,
		})),
	])
		failed(await parse({ currentIssue, outgoingCommits: { ...outgoingCommits, ...patch } }), /incompatible/);
});

test("a valid summary still requires a single JSON media type", async () => {
	for (const type of [
		"invalid+json",
		"text/plain, application/problem+json",
		"application/json; charset=utf-8, text/plain",
	]) {
		const fetch = async () => Response.json(summary, { headers: { "content-type": type } });
		failed(await fetchPeerSummary(url, new AbortController().signal, { ...io, fetch }), /JSON/);
	}
});

test("invalid URLs and already canceled reads never dispatch; rejected bodies are canceled", async () => {
	let calls = 0;
	let canceled = 0;
	const deps = {
		...io,
		fetch: async () => {
			calls++;
			return new Response(
				new ReadableStream({
					cancel() {
						canceled++;
					},
				}),
			);
		},
	};
	const signal = new AbortController().signal;
	failed(await fetchPeerSummary("invalid secret", signal, deps), /valid/);
	failed(await fetchPeerSummary(url, AbortSignal.abort(), deps), /canceled/);
	assert.equal(calls, 0);
	failed(await fetchPeerSummary(url, signal, deps), /JSON/);
	assert.equal(canceled, 1);
});

test("real peer requests preserve base paths, limit decoded bytes and drain stalls", { timeout: 10_000 }, async (t) => {
	const json = JSON.stringify(summary);
	const exact = json.padEnd(64 * 1024);
	let followed = false;
	let received = Promise.withResolvers<void>();
	const server = createServer((request, response) => {
		assert.equal(request.method, "GET");
		assert.equal(request.headers.accept, "application/json");
		assert.equal(request.headers.origin, undefined);
		assert.equal(request.headers.authorization, undefined);
		assert.equal(request.headers.cookie, undefined);
		response.setHeader("content-type", "application/json");
		switch (request.url) {
			case "/prefix/api/workspace/summary":
				response.setHeader("content-type", "application/problem+json; charset=utf-8");
				return response.end(exact);
			case "/redirect/api/workspace/summary":
				return response.writeHead(302, { location: "/destination" }).end("secret");
			case "/destination":
				followed = true;
				return response.end(json);
			case "/old/api/workspace/summary":
				return response.writeHead(404, "secret").end("secret");
			case "/gzip/api/workspace/summary":
				return response.writeHead(200, { "content-encoding": "gzip" }).end(gzipSync(`${exact} `));
			case "/text/api/workspace/summary":
				return response.writeHead(200, { "content-type": "text/plain" }).end(json);
			case "/malformed/api/workspace/summary":
				return response.end("{secret");
			case "/utf8/api/workspace/summary":
				response.write('{"secret":"');
				response.write(Buffer.from([0xff]));
				return response.end(`",${json.slice(1)}`);
			case "/network/api/workspace/summary":
				return response.destroy();
			case "/headers/api/workspace/summary":
				return received.resolve();
			case "/body/api/workspace/summary":
				response.write('{"currentIssue":');
				return received.resolve();
			default:
				assert.fail(request.url);
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(async () => {
		server.closeAllConnections();
		await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
	});
	const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
	const read = (path: string) => fetchPeerSummary(`${root}${path}/`, t.signal, io);
	assert.deepEqual((await read("prefix")).summary, summary);
	failed(await read("redirect"), /HTTP 302/);
	assert.equal(followed, false);
	failed(await read("old"), /HTTP 404/);
	failed(await read("gzip"), /64 KiB/);
	failed(await read("text"), /JSON/);
	for (const path of ["malformed", "utf8", "network"]) failed(await read(path), /valid/);

	for (const phase of ["headers", "body"]) {
		for (const mode of ["deadline", "cancel"]) {
			received = Promise.withResolvers<void>();
			const headers = Promise.withResolvers<void>();
			const controller = new AbortController();
			let deadline: (() => void) | undefined;
			let cleared = false;
			const pending = fetchPeerSummary(`${root}${phase}/`, controller.signal, {
				async fetch(input, init) {
					const response = await fetch(input, init);
					headers.resolve();
					return response;
				},
				setTimeout(callback, delay) {
					assert.equal(delay, 6_000);
					deadline = callback;
					return "timer";
				},
				clearTimeout(handle) {
					assert.equal(handle, "timer");
					cleared = true;
				},
			});
			await received.promise;
			if (phase === "body") {
				await headers.promise;
				await setImmediate();
			}
			if (mode === "deadline") {
				assert.ok(deadline);
				deadline();
			} else controller.abort();
			failed(await pending, mode === "deadline" ? /6-second deadline/ : /canceled/);
			assert.equal(cleared, true);
		}
	}
});
