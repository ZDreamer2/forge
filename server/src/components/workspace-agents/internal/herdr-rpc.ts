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

function record(value: unknown): value is Record<string, unknown> {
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

async function* responses(socket: Socket): AsyncGenerator<unknown> {
	const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
	const parts: Buffer[] = [];
	let size = 0;
	for await (const chunk of socket) {
		let start = 0;
		while (start < chunk.length) {
			const newline = chunk.indexOf(0x0a, start);
			const part = chunk.subarray(start, newline === -1 ? chunk.length : newline);
			size += part.length;
			if (size > lineLimit) throw new Error("Herdr response too large");
			parts.push(part);
			if (newline === -1) break;
			const line = Buffer.concat(parts, size);
			parts.length = 0;
			size = 0;
			start = newline + 1;
			yield JSON.parse(decoder.decode(line));
		}
	}
	throw new Error("Incomplete Herdr response");
}

export async function readHerdrCore(path: string, signal: AbortSignal): Promise<HerdrSnapshot | null> {
	signal.throwIfAborted();
	if (!path) throw new Error("Missing Herdr endpoint");
	const socket = new Socket();
	const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
	const destroy = () => socket.destroy();
	// Keep an error listener even between reads and during teardown.
	socket.on("error", destroy);
	signal.addEventListener("abort", destroy, { once: true });
	const replies = responses(socket);
	let sequence = 0;
	async function call(method: string, params: Record<string, unknown>) {
		signal.throwIfAborted();
		const id = ++sequence;
		socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
		const reply: unknown = (await replies.next()).value;
		if (!record(reply) || reply.jsonrpc !== "2.0" || reply.id !== id) throw new Error("Invalid Herdr response");
		if ("error" in reply) {
			const { error } = reply;
			if (
				method === "doc.get" &&
				!("result" in reply) &&
				record(error) &&
				Number.isInteger(error.code) &&
				typeof error.message === "string"
			) {
				return null;
			}
			throw new Error("Herdr request failed");
		}
		if (!record(reply.result)) throw new Error("Invalid Herdr result");
		return reply.result;
	}

	try {
		socket.connect({ path });
		const hello = await call("hello", { generation: 1 });
		if (
			hello?.generation !== 1 ||
			hello.framed !== false ||
			!record(hello.core) ||
			!validId(hello.core.id) ||
			!Array.isArray(hello.methods) ||
			!hello.methods.includes("doc.get") ||
			!hello.methods.includes("terminal.list")
		) {
			throw new Error("Unsupported Herdr core");
		}

		const doc = await call("doc.get", { name: "herdr-app" });
		if (!doc || doc.version === 0 || doc.value === null) return null;
		if (typeof doc.version !== "number" || !Number.isInteger(doc.version) || doc.version < 0 || !("value" in doc)) {
			throw new Error("Invalid Herdr document response");
		}
		const list = await call("terminal.list", {});
		if (!Array.isArray(list?.terminals) || !list.terminals.every(terminal)) {
			throw new Error("Invalid Herdr terminals");
		}
		return { coreId: hello.core.id, document: doc.value, terminals: list.terminals };
	} finally {
		signal.removeEventListener("abort", destroy);
		socket.destroy();
		await closed;
	}
}
