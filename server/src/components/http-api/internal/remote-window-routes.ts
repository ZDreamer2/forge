import { Hono } from "hono";
import type { RemoteWindowNavigateInput, RemoteWindowNavigateResult } from "../../api-contract/index.ts";
import type { RemoteWindow, RemoteWindowEvent } from "../../remote-window/index.ts";
import { readJsonBody } from "./json-body.ts";
import { apiError } from "./wire.ts";

export type RemoteWindowRouteDeps = {
	subscribeRemoteWindow: RemoteWindow["subscribe"];
	navigateRemoteWindow: RemoteWindow["navigate"];
};

function parseNavigateBody(text: string): RemoteWindowNavigateInput | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
	const record = parsed as Record<string, unknown>;
	const keys = Object.keys(record);
	if (keys.some((key) => key !== "window" && key !== "url" && key !== "relay")) return undefined;
	if (typeof record.window !== "string" || typeof record.url !== "string") return undefined;
	if (record.relay !== undefined && typeof record.relay !== "boolean") return undefined;
	return {
		window: record.window,
		url: record.url,
		...(record.relay !== undefined ? { relay: record.relay } : {}),
	};
}

export function createRemoteWindowRoutes({ subscribeRemoteWindow, navigateRemoteWindow }: RemoteWindowRouteDeps) {
	const routes = new Hono();

	routes.use("/remote-window/*", async (context, next) => {
		context.header("Cache-Control", "no-store");
		await next();
	});

	routes.get("/remote-window/events", (context) => {
		if (context.req.method !== "GET") {
			context.header("Allow", "GET");
			return context.json(apiError("method_not_allowed"), 405);
		}
		const params = new URL(context.req.url).searchParams;
		if (params.size !== 1 || params.getAll("window").length !== 1) {
			return context.json(apiError("invalid_request"), 400);
		}
		const windowId = params.get("window") ?? "";
		const pending: RemoteWindowEvent[] = [];
		let closedBeforeStart = false;
		let emitEvent: ((event: RemoteWindowEvent) => void) | undefined;
		let finishStream: (() => void) | undefined;

		const subscribed = subscribeRemoteWindow(windowId, {
			send: (event) => {
				if (emitEvent) emitEvent(event);
				else pending.push(event);
			},
			close: () => {
				closedBeforeStart = true;
				finishStream?.();
			},
		});
		if (!subscribed.ok) {
			return subscribed.reason === "invalid_window"
				? context.json(apiError("invalid_request"), 400)
				: context.json(apiError("internal_error"), 500);
		}

		const encoder = new TextEncoder();
		let cleanup: (() => void) | undefined;
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				let closed = false;
				let keepalive: ReturnType<typeof setInterval> | undefined;
				let unsubscribe: (() => void) | undefined = subscribed.unsubscribe;

				const finish = () => {
					if (closed) return;
					closed = true;
					if (keepalive !== undefined) clearInterval(keepalive);
					keepalive = undefined;
					context.req.raw.signal.removeEventListener("abort", finish);
					unsubscribe?.();
					unsubscribe = undefined;
					try {
						controller.close();
					} catch {
						// Stream may already be closed or canceled.
					}
				};
				cleanup = finish;
				finishStream = finish;

				const enqueue = (chunk: string) => {
					if (closed) return;
					try {
						controller.enqueue(encoder.encode(chunk));
					} catch {
						finish();
					}
				};
				emitEvent = (event) => {
					enqueue(`event: ${event.type}\ndata: ${JSON.stringify({ url: event.url })}\n\n`);
				};

				if (closedBeforeStart || context.req.raw.signal.aborted) {
					finish();
					return;
				}
				context.req.raw.signal.addEventListener("abort", finish, { once: true });
				enqueue(": connected\n\n");
				for (const event of pending.splice(0)) emitEvent(event);
				keepalive = setInterval(() => enqueue(": keepalive\n\n"), 25_000);
				keepalive.unref?.();
			},
			cancel() {
				cleanup?.();
			},
		});

		return new Response(stream, {
			status: 200,
			headers: {
				"Content-Type": "text/event-stream; charset=utf-8",
				"Cache-Control": "no-store",
				Connection: "keep-alive",
				"X-Accel-Buffering": "no",
			},
		});
	});

	routes.all("/remote-window/events", (context) => {
		context.header("Allow", "GET");
		return context.json(apiError("method_not_allowed"), 405);
	});

	routes.post("/remote-window/navigate", async (context) => {
		if (new URL(context.req.url).searchParams.size !== 0) {
			return context.json(apiError("invalid_request"), 400);
		}
		const input = await readJsonBody(context.req.raw, 4096, parseNavigateBody);
		if (!input) return context.json(apiError("invalid_request"), 400);
		const result = await navigateRemoteWindow(input, context.req.raw.signal);
		if (!result.ok) return context.json(apiError("invalid_request"), 400);
		const body: RemoteWindowNavigateResult = { delivered: result.delivered };
		return context.json(body);
	});

	routes.all("/remote-window/navigate", (context) => {
		context.header("Allow", "POST");
		return context.json(apiError("method_not_allowed"), 405);
	});

	return routes;
}
