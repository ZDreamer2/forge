import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchJson, type JsonFetchDependencies } from "../index.ts";

const options = {
	url: "info",
	base: "https://example.test/prefix/",
	signal: new AbortController().signal,
	timeoutMs: 125,
	maxBytes: 4,
};
const headers = { "Content-Type": "application/json" };

function transport(fetch: JsonFetchDependencies["fetch"]) {
	const timers = new Set<() => void>();
	const deps: JsonFetchDependencies = {
		fetch,
		setTimeout(callback, delay) {
			assert.equal(delay, options.timeoutMs);
			timers.add(callback);
			return callback;
		},
		clearTimeout(handle) {
			assert.ok(timers.delete(handle as () => void));
		},
	};
	return { deps, timers };
}

async function read(response: Response) {
	const { deps, timers } = transport(async () => response);
	const result = await fetchJson(options, deps);
	assert.equal(timers.size, 0);
	assert.ok(!response.body?.locked);
	return result;
}

test("resolves path prefixes and sends an anonymous manual-redirect JSON GET", async () => {
	const { deps, timers } = transport(async (input, init) => {
		assert.equal(String(input), "https://example.test/prefix/info");
		assert.ok(init?.signal && !init.signal.aborted);
		assert.deepEqual(init, {
			method: "GET",
			headers: { Accept: "application/json" },
			redirect: "manual",
			credentials: "omit",
			signal: init.signal,
		});
		return Response.json(null);
	});
	assert.deepEqual(await fetchJson(options, deps), { ok: true, value: null });
	assert.equal(timers.size, 0);
});

test("sends an anonymous manual-redirect JSON POST when method and body are supplied", async () => {
	const { deps, timers } = transport(async (input, init) => {
		assert.equal(String(input), "https://example.test/prefix/info");
		assert.ok(init?.signal && !init.signal.aborted);
		assert.deepEqual(init, {
			method: "POST",
			headers: { Accept: "application/json", "Content-Type": "application/json" },
			body: '{"ok":true}',
			redirect: "manual",
			credentials: "omit",
			signal: init.signal,
		});
		return Response.json({ ok: true });
	});
	assert.deepEqual(await fetchJson({ ...options, maxBytes: 64, method: "POST", body: '{"ok":true}' }, deps), {
		ok: true,
		value: { ok: true },
	});
	assert.equal(timers.size, 0);
});

test("pre-abort precedes URL validation; neither failure starts a timer or fetch", async () => {
	const unexpected = () => assert.fail("unexpected transport work");
	const deps = { fetch: unexpected, setTimeout: unexpected, clearTimeout: unexpected };
	for (const invalid of [{ base: "bad" }, { url: "ftp://example.test/" }, { url: "http://[" }]) {
		const request = { ...options, ...invalid };
		assert.deepEqual(await fetchJson(request, deps), { ok: false, reason: "invalid_url" });
		assert.deepEqual(await fetchJson({ ...request, signal: AbortSignal.abort() }, deps), {
			ok: false,
			reason: "aborted",
		});
	}
});

test("requires a single JSON MIME type before inspecting the body", async () => {
	for (const type of ["Application/JSON; charset=utf-8", "application/problem+json"]) {
		assert.deepEqual(await read(new Response("[]", { headers: { "Content-Type": type } })), { ok: true, value: [] });
	}
	for (const type of [
		"text/json",
		"application/+json",
		"bad+json",
		"application/json, text/plain",
		'application/json; profile="a,b"',
	]) {
		assert.deepEqual(await read(new Response(null, { headers: { "Content-Type": type } })), {
			ok: false,
			reason: "media_type",
		});
	}
	assert.deepEqual(await read(new Response(null)), { ok: false, reason: "media_type" });
	assert.deepEqual(await read(new Response(null, { headers })), { ok: false, reason: "empty_body" });
});

test("streams split UTF-8 at the byte cap and distinguishes decoder failures from JSON syntax", async () => {
	const split = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(Uint8Array.of(0x22, 0xc3));
			controller.enqueue(Uint8Array.of(0xa9, 0x22));
			controller.close();
		},
	});
	assert.deepEqual(await read(new Response(split, { headers })), { ok: true, value: "é" });
	for (const bytes of [Uint8Array.of(0x22, 0xff, 0x22), Uint8Array.of(0x22, 0xc3)]) {
		assert.deepEqual(await read(new Response(bytes, { headers })), { ok: false, reason: "network" });
	}
	assert.deepEqual(await read(new Response("{", { headers })), { ok: false, reason: "invalid_json" });
});

test("cancels unread HTTP failures and oversized streams even when cleanup rejects", async () => {
	for (const status of [302, 200]) {
		let canceled = false;
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode('"é'));
				controller.enqueue(new TextEncoder().encode('a"'));
			},
			cancel() {
				canceled = true;
				throw new Error("already aborted");
			},
		});
		const result = await read(new Response(body, { status, headers: { ...headers, "Content-Length": "1" } }));
		assert.deepEqual(
			result,
			status === 302 ? { ok: false, reason: "http_status", status } : { ok: false, reason: "too_large" },
		);
		assert.ok(canceled);
	}
});

test("deadline and cancellation override late responses even if fetch ignores the signal", async () => {
	for (const reason of ["timeout", "aborted"]) {
		const parent = new AbortController();
		const response = new Response("error", { status: 500 });
		const { deps, timers } = transport(async () => response);
		const pending = fetchJson({ ...options, signal: parent.signal }, deps);
		assert.equal(timers.size, 1);
		if (reason === "timeout") {
			for (const expire of timers) expire();
		} else parent.abort();
		assert.deepEqual(await pending, { ok: false, reason });
		assert.equal(timers.size, 0);
		assert.ok(response.bodyUsed);
	}
});

test("checks cancellation after a pending read and releases its lock", async () => {
	const parent = new AbortController();
	const body = new ReadableStream<Uint8Array>(
		{
			pull(controller) {
				parent.abort();
				controller.close();
			},
		},
		{ highWaterMark: 0 },
	);
	const { deps, timers } = transport(async () => new Response(body, { headers }));
	assert.deepEqual(await fetchJson({ ...options, signal: parent.signal }, deps), { ok: false, reason: "aborted" });
	assert.equal(timers.size, 0);
	assert.ok(!body.locked);
});

test("discards network exception details and clears the deadline", async () => {
	const { deps, timers } = transport(async () => {
		throw new Error("private");
	});
	assert.deepEqual(await fetchJson(options, deps), { ok: false, reason: "network" });
	assert.equal(timers.size, 0);
});
