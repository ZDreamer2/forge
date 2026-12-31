interface GitLabRequest {
	url: string;
	token: string;
	signal: AbortSignal;
	method: "GET" | "POST" | "PUT" | "DELETE";
	body?: unknown;
	maxBytes: number;
	fetch?: typeof fetch;
}

export type GitLabResult =
	| { ok: true; status: number; data: unknown; nextPage: string | null }
	| { ok: false; status: number; data?: unknown; tooLarge?: true };

class ResponseTooLarge extends Error {}

async function readJson(body: ReadableStream<Uint8Array>, signal: AbortSignal, maxBytes: number): Promise<unknown> {
	const reader = body.getReader();
	const cancel = () => {
		void reader.cancel().catch(() => {});
	};
	signal.addEventListener("abort", cancel, { once: true });
	try {
		const chunks: Uint8Array[] = [];
		let size = 0;
		for (;;) {
			const { done, value } = await reader.read();
			signal.throwIfAborted();
			if (done) break;
			size += value.byteLength;
			if (size > maxBytes) throw new ResponseTooLarge();
			chunks.push(value);
		}
		return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
	} finally {
		signal.removeEventListener("abort", cancel);
		cancel();
		reader.releaseLock();
	}
}

async function send({
	url,
	token,
	signal,
	method,
	body,
	maxBytes,
	fetch = globalThis.fetch,
}: GitLabRequest): Promise<GitLabResult> {
	let status = 0;
	try {
		const response = await fetch(url, {
			method,
			signal,
			redirect: "error",
			headers: { "PRIVATE-TOKEN": token, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		if (signal.aborted || response.redirected) {
			void response.body?.cancel().catch(() => {});
			return { ok: false, status: 0 };
		}
		status = response.status;
		const nextPage = response.headers.get("x-next-page");
		if (status === 204) return { ok: true, status, data: undefined, nextPage };
		if (!response.body) return { ok: false, status };
		const declared = response.headers.get("content-length");
		if (declared && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
			void response.body.cancel().catch(() => {});
			return { ok: false, status, tooLarge: true };
		}
		const data = await readJson(response.body, signal, maxBytes);
		return response.ok ? { ok: true, status, data, nextPage } : { ok: false, status, data };
	} catch (error) {
		// Never surface fetch or decoder exceptions: they may include private headers or response text.
		return error instanceof ResponseTooLarge ? { ok: false, status, tooLarge: true } : { ok: false, status };
	}
}

export async function gitLabRequest(request: GitLabRequest): Promise<GitLabResult> {
	const { signal, maxBytes } = request;
	const failed = { ok: false, status: 0 } as const;
	if (signal.aborted || !Number.isSafeInteger(maxBytes) || maxBytes < 1) return failed;
	// A caller's deadline must hold even for a fetch implementation that ignores cancellation.
	const cancelled = Promise.withResolvers<GitLabResult>();
	const abort = () => cancelled.resolve(failed);
	signal.addEventListener("abort", abort, { once: true });
	try {
		return await Promise.race([send(request), cancelled.promise]);
	} finally {
		signal.removeEventListener("abort", abort);
	}
}
