import { MIMEType } from "node:util";

export interface JsonFetchDependencies {
	readonly fetch: typeof globalThis.fetch;
	setTimeout(callback: () => void, delay: number): unknown;
	clearTimeout(handle: unknown): void;
}

export interface JsonFetchOptions {
	readonly url: string;
	readonly base: string;
	readonly signal: AbortSignal;
	readonly timeoutMs: number;
	readonly maxBytes: number;
	readonly method?: "GET" | "POST";
	readonly body?: string;
}

export type JsonFetchResult =
	| { readonly ok: true; readonly value: unknown }
	| { readonly ok: false; readonly reason: "http_status"; readonly status: number }
	| {
			readonly ok: false;
			readonly reason:
				| "invalid_url"
				| "aborted"
				| "timeout"
				| "media_type"
				| "empty_body"
				| "too_large"
				| "invalid_json"
				| "network";
	  };

function jsonMediaType(header: string | null): boolean {
	// Reject combined Content-Type fields, even at the cost of rejecting commas inside parameters.
	if (!header || header.includes(",")) return false;
	try {
		const media = new MIMEType(header);
		return media.essence === "application/json" || (media.subtype.length > 5 && media.subtype.endsWith("+json"));
	} catch {
		return false;
	}
}

export async function fetchJson(
	{ url, base, signal, timeoutMs, maxBytes, method = "GET", body }: JsonFetchOptions,
	deps: JsonFetchDependencies,
): Promise<JsonFetchResult> {
	if (signal.aborted) return { ok: false, reason: "aborted" };
	let target: URL;
	try {
		target = new URL(url, base);
	} catch {
		return { ok: false, reason: "invalid_url" };
	}
	if (target.protocol !== "http:" && target.protocol !== "https:") return { ok: false, reason: "invalid_url" };

	const controller = new AbortController();
	const request = AbortSignal.any([signal, controller.signal]);
	const timeout = deps.setTimeout(() => controller.abort(), timeoutMs);
	let response: Response | undefined;
	let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
	try {
		const headers: Record<string, string> =
			body === undefined
				? { Accept: "application/json" }
				: { Accept: "application/json", "Content-Type": "application/json" };
		response = await deps.fetch(target, {
			method,
			headers,
			...(body === undefined ? {} : { body }),
			redirect: "manual",
			credentials: "omit",
			signal: request,
		});
		request.throwIfAborted();
		if (!response.ok) return { ok: false, reason: "http_status", status: response.status };
		if (!jsonMediaType(response.headers.get("content-type"))) return { ok: false, reason: "media_type" };
		if (!response.body) return { ok: false, reason: "empty_body" };
		reader = response.body.getReader();
		const decoder = new TextDecoder("utf-8", { fatal: true });
		let size = 0;
		let text = "";
		while (true) {
			const chunk = await reader.read();
			request.throwIfAborted();
			if (chunk.done) break;
			// Fetch exposes decompressed bytes, unlike Content-Length.
			size += chunk.value.byteLength;
			if (size > maxBytes) return { ok: false, reason: "too_large" };
			text += decoder.decode(chunk.value, { stream: true });
		}
		text += decoder.decode();
		try {
			return { ok: true, value: JSON.parse(text) };
		} catch {
			return { ok: false, reason: "invalid_json" };
		}
	} catch {
		if (controller.signal.aborted) return { ok: false, reason: "timeout" };
		if (signal.aborted) return { ok: false, reason: "aborted" };
		return { ok: false, reason: "network" };
	} finally {
		controller.abort();
		deps.clearTimeout(timeout);
		try {
			if (reader) await reader.cancel();
			else await response?.body?.cancel();
		} catch {
			// Aborting the request may already have errored the body.
		} finally {
			reader?.releaseLock();
		}
	}
}
