import { Socket } from "node:net";
import { validId } from "./identity.ts";

export interface Terminal {
	readonly address: string;
	readonly state: string;
	readonly labels: Readonly<Record<string, string>>;
	readonly status?: { readonly state: string; readonly app?: string } | null;
}

export interface HerdrSnapshot {
	readonly coreId: string;
	readonly document: unknown;
	readonly terminals: readonly Terminal[];
}

const lineLimit = 2 * 1024 * 1024;
type Fields = Record<string, unknown>;

function record(value: unknown): value is Fields {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function terminal(value: unknown): value is Terminal {
	if (!record(value)) return false;
	const { address, state, labels, status } = value;
	return (
		typeof address === "string" &&
		typeof state === "string" &&
		record(labels) &&
		Object.values(labels).every((label) => typeof label === "string") &&
		(status == null ||
			(record(status) &&
				typeof status.state === "string" &&
				(status.app === undefined || typeof status.app === "string")))
	);
}

type Call = (method: string, params: Fields, beforeWrite?: () => void) => Promise<Fields>;

async function withCore<T>(path: string, caller: AbortSignal, run: (call: Call, signal: AbortSignal) => Promise<T>) {
	caller.throwIfAborted();
	if (!path) throw new Error("Missing Herdr endpoint");
	const socket = new Socket();
	const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
	const failure = new AbortController();
	const signal = AbortSignal.any([caller, failure.signal]);
	let pending: PromiseWithResolvers<unknown> | undefined;
	const destroy = () => {
		pending?.reject(signal.reason);
		socket.destroy();
	};
	signal.addEventListener("abort", destroy, { once: true });
	const disconnected = () => failure.abort(new Error("Incomplete Herdr response"));
	socket.on("error", disconnected).on("end", disconnected).on("close", disconnected);

	// Only one request is outstanding. Keep reading even during filesystem checks:
	// a FIN or unsolicited bytes invalidate the connection before dispatch.
	const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
	const parts: Buffer[] = [];
	let size = 0;
	socket.on("data", (chunk: Buffer) => {
		try {
			const newline = chunk.indexOf(0x0a);
			if (!pending || (newline !== -1 && newline !== chunk.length - 1)) throw new Error("Unexpected Herdr data");
			const part = newline === -1 ? chunk : chunk.subarray(0, newline);
			size += part.length;
			if (size > lineLimit) throw new Error("Herdr response too large");
			parts.push(part);
			if (newline === -1) return;
			pending.resolve(JSON.parse(decoder.decode(Buffer.concat(parts, size))));
			pending = undefined;
			parts.length = 0;
			size = 0;
		} catch (error) {
			failure.abort(error);
		}
	});

	let sequence = 0;
	const call: Call = async (method, params, beforeWrite) => {
		signal.throwIfAborted();
		if (!socket.writable || socket.readableEnded || socket.destroyed) throw new Error("Closed Herdr socket");
		const id = ++sequence;
		const line = `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
		beforeWrite?.();
		pending = Promise.withResolvers<unknown>();
		socket.write(line);
		const reply = await pending.promise;
		if (!record(reply) || reply.jsonrpc !== "2.0" || reply.id !== id || "error" in reply === "result" in reply) {
			throw new Error("Invalid Herdr response");
		}
		if ("error" in reply) {
			const { error } = reply;
			if (!record(error) || !Number.isInteger(error.code) || typeof error.message !== "string") {
				throw new Error("Invalid Herdr error");
			}
		} else if (!record(reply.result)) throw new Error("Invalid Herdr result");
		return reply;
	};
	try {
		socket.connect({ path });
		return await run(call, signal);
	} finally {
		signal.removeEventListener("abort", destroy);
		socket.destroy();
		await closed;
	}
}

async function handshake(call: Call, sending: boolean) {
	const { result: hello } = await call("hello", { generation: 1 });
	if (
		!record(hello) ||
		hello.generation !== 1 ||
		hello.framed !== false ||
		!record(hello.core) ||
		!validId(hello.core.id) ||
		!Array.isArray(hello.methods) ||
		!hello.methods.includes("doc.get") ||
		!hello.methods.includes("terminal.list") ||
		(sending && !hello.methods.includes("terminal.send"))
	)
		throw new Error("Unsupported Herdr core");
	return hello.core.id;
}

async function snapshot(call: Call, coreId: string): Promise<HerdrSnapshot | null> {
	const { result: doc } = await call("doc.get", { name: "herdr-app" });
	if (!record(doc) || doc.version === 0 || doc.value === null) return null;
	if (typeof doc.version !== "number" || !Number.isInteger(doc.version) || doc.version < 0 || !("value" in doc)) {
		throw new Error("Invalid Herdr document response");
	}
	const { result: list } = await call("terminal.list", {});
	if (!record(list) || !Array.isArray(list.terminals) || !list.terminals.every(terminal)) {
		throw new Error("Invalid Herdr terminals");
	}
	return { coreId, document: doc.value, terminals: list.terminals };
}

export function readHerdrCore(path: string, signal: AbortSignal) {
	return withCore(path, signal, async (call) => snapshot(call, await handshake(call, false)));
}

// Only explicit pre-delivery failures make a retry safe. In particular, a
// recognizable kind cannot override an internal error or a contradictory code.
function classify({ result, error }: Fields) {
	if (record(result) && typeof result.turn === "number" && Number.isSafeInteger(result.turn) && result.turn >= 0)
		return "accepted";
	if (!record(error)) return "uncertain";
	const { code, data } = error;
	if (data !== undefined && !record(data)) return "uncertain";
	const kind = data?.kind;
	if (code === -32000) {
		if (kind === "blocked") return "blocked";
		if (kind === "not_found" || kind === "finished" || kind === "machine_unknown") return "recipient_unavailable";
		if (kind === "status_mismatch" || kind === "config") return "refused";
	}
	if (code === -32602 && (kind === undefined || kind === "invalid_params")) return "refused";
	if (code === -32601 && kind === undefined) return "refused";
	return "uncertain";
}

export function sendHerdrCore(
	path: string,
	signal: AbortSignal,
	input: { coreId: string; address: string; text: string },
	verify: (snapshot: HerdrSnapshot, signal: AbortSignal) => Promise<boolean>,
	beforeWrite: () => void,
) {
	return withCore(path, signal, async (call, connected) => {
		const coreId = await handshake(call, true);
		if (input.coreId !== coreId) return "recipient_unavailable" as const;
		const current = await snapshot(call, coreId);
		if (!current) return "metadata_unavailable" as const;
		const eligible = await verify(current, connected);
		connected.throwIfAborted();
		if (!eligible) return "ineligible" as const;
		return classify(await call("terminal.send", { terminal: input.address, text: input.text }, beforeWrite));
	});
}
