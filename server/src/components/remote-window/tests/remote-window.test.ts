import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createRemoteWindow, type RemoteWindowEvent } from "../index.ts";
import { isRemoteWindowId, isRemoteWindowTargetUrl } from "../internal/remote-window.ts";

test("validates remote window IDs and loopback target URLs", () => {
	assert.equal(isRemoteWindowId("herdr"), true);
	assert.equal(isRemoteWindowId("herdr_1-a"), true);
	assert.equal(isRemoteWindowId(""), false);
	assert.equal(isRemoteWindowId("-bad"), false);
	assert.equal(isRemoteWindowId("UPPER"), false);
	assert.equal(isRemoteWindowId("a".repeat(33)), false);

	assert.equal(isRemoteWindowTargetUrl("http://127.0.0.1:4310/"), true);
	assert.equal(isRemoteWindowTargetUrl("http://127.0.0.1:4312/?window=herdr&resume=1"), true);
	assert.equal(isRemoteWindowTargetUrl("https://127.0.0.1:4310/"), false);
	assert.equal(isRemoteWindowTargetUrl("http://localhost:4310/"), false);
	assert.equal(isRemoteWindowTargetUrl("http://example.com:4310/"), false);
	assert.equal(isRemoteWindowTargetUrl("http://127.0.0.1/"), false);
	assert.equal(isRemoteWindowTargetUrl("http://127.0.0.1:4310/api/workspace"), false);
	assert.equal(isRemoteWindowTargetUrl("http://user:pass@127.0.0.1:4310/"), false);
});

test("delivers navigation locally to matching window subscribers and cleans up on unsubscribe/close", async () => {
	const remoteWindow = createRemoteWindow();
	const received: RemoteWindowEvent[] = [];
	let closed = false;
	assert.deepEqual(
		remoteWindow.subscribe("BAD", {
			send: () => {},
			close: () => {},
		}),
		{ ok: false, reason: "invalid_window" },
	);
	assert.deepEqual(await remoteWindow.navigate({ window: "herdr", url: "https://example.com/" }), {
		ok: false,
		reason: "invalid_request",
	});

	const sub = remoteWindow.subscribe("herdr", {
		send: (event) => received.push(event),
		close: () => {
			closed = true;
		},
	});
	assert.equal(sub.ok, true);

	assert.deepEqual(
		await remoteWindow.navigate({ window: "other", url: "http://127.0.0.1:4310/?window=other&resume=1" }),
		{
			ok: true,
			delivered: false,
		},
	);
	assert.deepEqual(
		await remoteWindow.navigate({ window: "herdr", url: "http://127.0.0.1:4312/?window=herdr&resume=1" }),
		{
			ok: true,
			delivered: true,
		},
	);
	assert.deepEqual(received, [{ type: "navigate", url: "http://127.0.0.1:4312/?window=herdr&resume=1" }]);

	sub.unsubscribe();
	assert.deepEqual(
		await remoteWindow.navigate({ window: "herdr", url: "http://127.0.0.1:4312/?window=herdr&resume=1" }),
		{
			ok: true,
			delivered: false,
		},
	);

	const sub2 = remoteWindow.subscribe("herdr", {
		send: () => {},
		close: () => {
			closed = true;
		},
	});
	assert.equal(sub2.ok, true);
	await remoteWindow.close();
	assert.equal(closed, true);
	assert.deepEqual(
		remoteWindow.subscribe("herdr", {
			send: () => {},
			close: () => {},
		}),
		{ ok: false, reason: "closed" },
	);
});

test("relays navigation only to loopback peer servers when no local subscriber is connected", {
	timeout: 10_000,
}, async (t) => {
	const peerReceived: unknown[] = [];
	const peer = createServer(async (request, response) => {
		if (request.url !== "/api/remote-window/navigate" || request.method !== "POST") {
			response.writeHead(404);
			response.end();
			return;
		}
		assert.equal(request.headers.origin, undefined);
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(Buffer.from(chunk));
		const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		peerReceived.push(body);
		response.writeHead(200, { "Content-Type": "application/json" });
		response.end(JSON.stringify({ delivered: true }));
	});
	await new Promise<void>((resolve) => peer.listen(0, "127.0.0.1", resolve));
	t.after(async () => {
		peer.closeAllConnections();
		await new Promise<void>((resolve, reject) => peer.close((error) => (error ? reject(error) : resolve())));
	});
	const peerUrl = `http://127.0.0.1:${(peer.address() as AddressInfo).port}/`;

	const fetchedUrls: string[] = [];
	const remoteWindow = createRemoteWindow({
		selfUrl: "http://127.0.0.1:4310/",
		inspectTargets: () => [
			{ url: "http://127.0.0.1:4310/" },
			{ url: "https://example.com/" },
			{ url: "http://localhost:4315/" },
			{ url: peerUrl },
		],
		fetch: (input, init) => {
			fetchedUrls.push(String(input));
			return globalThis.fetch(input, init);
		},
	});
	t.after(() => remoteWindow.close());

	const noRelay = await remoteWindow.navigate({
		window: "herdr",
		url: "http://127.0.0.1:4312/?window=herdr&resume=1",
		relay: false,
	});
	assert.deepEqual(noRelay, { ok: true, delivered: false });
	assert.equal(peerReceived.length, 0);

	const relayed = await remoteWindow.navigate({
		window: "herdr",
		url: "http://127.0.0.1:4312/?window=herdr&resume=1",
	});
	assert.deepEqual(relayed, { ok: true, delivered: true });
	assert.deepEqual(fetchedUrls, [`${peerUrl}api/remote-window/navigate`]);
	assert.deepEqual(peerReceived, [
		{ window: "herdr", url: "http://127.0.0.1:4312/?window=herdr&resume=1", relay: false },
	]);
});
