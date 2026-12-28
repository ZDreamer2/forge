import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { readHerdrCore, sendHerdrCore } from "../internal/herdr-rpc.ts";

const input = { coreId: "ядро", address: "t1", text: "Привет\n🌍" };
const requests = [
	{ jsonrpc: "2.0", id: 1, method: "hello", params: { generation: 1 } },
	{ jsonrpc: "2.0", id: 2, method: "doc.get", params: { name: "herdr-app" } },
	{ jsonrpc: "2.0", id: 3, method: "terminal.list", params: {} },
	{ jsonrpc: "2.0", id: 4, method: "terminal.send", params: { terminal: input.address, text: input.text } },
];
const hello = { generation: 1, framed: false, core: { id: "ядро" }, methods: ["terminal.list", "doc.get", "extra"] };
const doc = { version: 1, value: { spaces: [] } };
const terminal = { address: "t1", state: "live", labels: { "herdr.tab": "a" } };
const limit = 2 * 1024 * 1024;

function result(id: number, value: unknown) {
	return `${JSON.stringify({ jsonrpc: "2.0", id, result: value, extra: true })}\n`;
}

function failure(id: number) {
	return `${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: "private" } })}\n`;
}

type Reply = string | Buffer | ((socket: Socket) => void);

test("existing Herdr core over one short-lived socket per scan", { timeout: 10_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "forge-rpc-"));
	const path = join(directory, "core.sock");
	const server = createServer();
	t.after(async () => {
		server.close();
		await rm(directory, { recursive: true, force: true });
	});
	server.listen(path);
	await once(server, "listening");

	function scan(replies: Reply[], signal = t.signal) {
		return exchange(replies, () => readHerdrCore(path, signal));
	}

	async function exchange<T>(replies: Reply[], run: () => Promise<T>) {
		const closed = Promise.withResolvers<void>();
		const received: unknown[] = [];
		server.once("connection", (socket) => {
			socket.once("close", () => closed.resolve());
			socket.on("error", () => socket.destroy());
			const lines = createInterface({ input: socket });
			lines.on("error", () => socket.destroy());
			lines.on("line", (line) => {
				const reply = replies[received.length];
				received.push(JSON.parse(line));
				if (typeof reply === "function") reply(socket);
				else if (reply !== undefined) socket.write(reply);
				else socket.destroy();
			});
		});
		try {
			return await run();
		} finally {
			await closed.promise;
			// Check requests outside assert.rejects so a wrong RPC sequence cannot count as a protocol failure.
			t.after(() => assert.deepEqual(received, requests.slice(0, replies.length)));
		}
	}

	const greeting = result(1, hello);
	const document = result(2, doc);
	await t.test("split UTF-8, exact byte cap, optional statuses and extra fields", async () => {
		const terminals = [
			terminal,
			{ ...terminal, address: "t2", status: null, reported: true },
			{ ...terminal, address: "t3", status: { state: "idle", app: "Pi" } },
			{ ...terminal, address: "t4", status: { state: "future" } },
		];
		const bytes = Buffer.from(greeting);
		const split = bytes.indexOf("я") + 1;
		const snapshot = await scan([
			(socket) => {
				socket.write(bytes.subarray(0, split));
				setImmediate(() => socket.write(bytes.subarray(split)));
			},
			document.padStart(limit + 1),
			result(3, { terminals }),
		]);
		assert.deepEqual(snapshot, { coreId: hello.core.id, document: doc.value, terminals });
	});

	await t.test("missing metadata skips terminal.list", async () => {
		for (const reply of [failure(2), result(2, { ...doc, version: 0 }), result(2, { version: 1, value: null })]) {
			assert.equal(await scan([greeting, reply]), null);
		}
	});

	await t.test("rejects invalid envelopes, capabilities and result shapes", async () => {
		for (const reply of [
			"not JSON\n",
			greeting.replace("2.0", "1.0"),
			result(2, hello),
			failure(1),
			result(1, { ...hello, generation: 2 }),
			result(1, { ...hello, framed: true }),
			result(1, { ...hello, methods: ["terminal.list"] }),
			result(1, { ...hello, methods: ["doc.get"] }),
			...["", "a\nb", "x".repeat(4096)].map((id) => result(1, { ...hello, core: { id } })),
		])
			await assert.rejects(scan([reply]));
		await assert.rejects(scan([greeting, result(2, { version: 1 })]));
		await assert.rejects(scan([greeting, document, failure(3)]));
		await assert.rejects(scan([greeting, document, result(3, { terminals: {} })]));
		for (const invalid of [
			null,
			{ ...terminal, address: 1 },
			{ ...terminal, state: null },
			{ ...terminal, labels: null },
			{ ...terminal, labels: [] },
			{ ...terminal, labels: { bad: 1 } },
			{ ...terminal, status: false },
			{ ...terminal, status: {} },
			{ ...terminal, status: { state: "idle", app: 1 } },
		])
			await assert.rejects(scan([greeting, document, result(3, { terminals: [terminal, invalid] })]));
	});

	await t.test("rejects malformed UTF-8, truncated lines and overflow without waiting for LF", async () => {
		const invalid = Buffer.from(greeting);
		invalid[invalid.indexOf("я")] = 0xff;
		await assert.rejects(scan([invalid]), TypeError);
		await assert.rejects(scan([(socket) => socket.end(greeting.trimEnd())]));
		await assert.rejects(scan([Buffer.alloc(limit + 1, 0x20)]), /too large/);
	});

	const capable = { ...hello, methods: [...hello.methods, "terminal.send"] };
	const preflight = [result(1, capable), document, result(3, { terminals: [terminal] })];
	function send(replies: Reply[], verify: Parameters<typeof sendHerdrCore>[3] = async () => true) {
		return exchange(replies, () => sendHerdrCore(path, t.signal, input, verify, () => {}));
	}

	await t.test("no dispatch on wrong core, missing capability, missing metadata or failed verification", async () => {
		assert.equal(await send([result(1, { ...capable, core: { id: "other" } })]), "recipient_unavailable");
		await assert.rejects(send([greeting]));
		assert.equal(await send([result(1, capable), failure(2)]), "metadata_unavailable");
		assert.equal(await send(preflight, async () => false), "ineligible");
	});

	await t.test("peer FIN or unsolicited data cancels a held preflight before dispatch", async () => {
		for (const finish of [(socket: Socket) => socket.end(), (socket: Socket) => socket.write(result(4, { turn: 1 }))]) {
			let peer: Socket;
			await assert.rejects(
				send(
					[
						result(1, capable),
						document,
						(socket) => {
							peer = socket;
							socket.write(result(3, { terminals: [] }));
						},
					],
					async (_, signal) => {
						finish(peer);
						await once(signal, "abort");
						return true;
					},
				),
			);
		}
	});

	await t.test("only valid turns and consistent pre-delivery errors have definite outcomes", async () => {
		const submit = (reply: Reply) => send([...preflight, reply]);
		assert.equal(await submit(result(4, { turn: 0, started: false })), "accepted");
		for (const turn of [undefined, -1, 0.1, 2 ** 53, "1"]) assert.equal(await submit(result(4, { turn })), "uncertain");
		for (const [code, kind, expected] of [
			[-32000, "blocked", "blocked"],
			[-32000, "not_found", "recipient_unavailable"],
			[-32000, "finished", "recipient_unavailable"],
			[-32000, "machine_unknown", "recipient_unavailable"],
			[-32000, "status_mismatch", "refused"],
			[-32000, "config", "refused"],
			[-32602, undefined, "refused"],
			[-32602, "invalid_params", "refused"],
			[-32601, undefined, "refused"],
			[-32000, undefined, "uncertain"],
			[-32000, "unavailable", "uncertain"],
			[-32000, "cancelled", "uncertain"],
			[-32603, "blocked", "uncertain"],
			[-32602, "unavailable", "uncertain"],
			[-32601, "blocked", "uncertain"],
		] as const) {
			const error = { code, message: "private", data: kind ? { kind } : undefined };
			assert.equal(await submit(`${JSON.stringify({ jsonrpc: "2.0", id: 4, error })}\n`), expected);
		}
		for (const reply of [
			result(5, { turn: 1 }),
			result(4, { turn: 1 }).replace('"extra":true', '"error":{"code":-32601,"message":"private"}'),
			failure(4).replace('"private"', "null"),
			"malformed\n",
			(socket: Socket) => socket.end(),
		]) {
			await assert.rejects(submit(reply));
		}
	});

	await t.test("abort closes a blocked socket; missing and invalid paths reject", async () => {
		const controller = new AbortController();
		await assert.rejects(scan([greeting, () => controller.abort()], controller.signal));
		await assert.rejects(readHerdrCore(path, controller.signal));
		await assert.rejects(readHerdrCore(join(directory, "missing.sock"), t.signal));
		await assert.rejects(readHerdrCore("", t.signal));
	});
});
