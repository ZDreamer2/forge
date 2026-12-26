import { fetchJson, type JsonFetchDependencies } from "../../../lib/json-fetch/index.ts";

export interface RemoteWindowEvent {
	readonly type: "navigate";
	readonly url: string;
}

export interface RemoteWindowSubscription {
	readonly send: (event: RemoteWindowEvent) => void;
	readonly close: () => void;
}

export type RemoteWindowSubscribeResult =
	| { readonly ok: true; readonly unsubscribe: () => void }
	| { readonly ok: false; readonly reason: "invalid_window" | "closed" };

export interface RemoteWindowNavigateRequest {
	readonly window: string;
	readonly url: string;
	readonly relay?: boolean;
}

export type RemoteWindowNavigateResult =
	| { readonly ok: true; readonly delivered: boolean }
	| { readonly ok: false; readonly reason: "invalid_request" };

export interface RemoteWindowTarget {
	readonly url: string;
}

export interface RemoteWindowDeps extends Partial<JsonFetchDependencies> {
	readonly selfUrl?: string;
	readonly inspectTargets?: () => readonly RemoteWindowTarget[] | null;
	readonly relayTimeoutMs?: number;
}

export interface RemoteWindow {
	subscribe(windowId: string, subscription: RemoteWindowSubscription): RemoteWindowSubscribeResult;
	navigate(request: RemoteWindowNavigateRequest, signal?: AbortSignal): Promise<RemoteWindowNavigateResult>;
	close(): Promise<void>;
}

const windowIdPattern = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const maxRelayResponseBytes = 4096;
const maxRelayWorkers = 4;

export function isRemoteWindowId(value: unknown): value is string {
	return typeof value === "string" && windowIdPattern.test(value);
}

export function isRemoteWindowTargetUrl(value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0 || Buffer.byteLength(value, "utf8") > 4096) return false;
	if (value.includes("\\")) return false;
	for (const character of value) {
		const code = character.charCodeAt(0);
		if (code <= 32 || code === 127) return false;
	}
	try {
		const parsed = new URL(value);
		if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1") return false;
		if (!parsed.port || parsed.username || parsed.password) return false;
		const port = Number(parsed.port);
		if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
		return parsed.pathname === "/";
	} catch {
		return false;
	}
}

function normalizeLoopbackPeerBase(raw: string): string | null {
	try {
		const parsed = new URL(raw);
		if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1") return null;
		if (!parsed.port || parsed.username || parsed.password) return null;
		const port = Number(parsed.port);
		if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
		return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}/`;
	} catch {
		return null;
	}
}

function isDeliveredPayload(value: unknown): boolean {
	return value !== null && typeof value === "object" && (value as Record<string, unknown>).delivered === true;
}

export function createRemoteWindow(deps: RemoteWindowDeps = {}): RemoteWindow {
	const io: JsonFetchDependencies = {
		fetch: deps.fetch ?? globalThis.fetch,
		setTimeout:
			deps.setTimeout ??
			((callback, delay) => {
				const timer = setTimeout(callback, delay);
				timer.unref?.();
				return timer;
			}),
		clearTimeout: deps.clearTimeout ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)),
	};
	const relayTimeoutMs = deps.relayTimeoutMs ?? 1_500;
	const normalizedSelf = deps.selfUrl ? normalizeLoopbackPeerBase(deps.selfUrl) : null;
	const windows = new Map<string, Set<RemoteWindowSubscription>>();
	const activeRelays = new Set<{ controller: AbortController; promise: Promise<unknown> }>();
	let closed = false;

	function deliverLocal(windowId: string, url: string): boolean {
		const listeners = windows.get(windowId);
		if (!listeners || listeners.size === 0) return false;
		const event: RemoteWindowEvent = { type: "navigate", url };
		for (const listener of [...listeners]) {
			try {
				listener.send(event);
			} catch {
				// Ignore failed client sinks so other listeners still receive the update.
			}
		}
		return true;
	}

	async function relayToPeers(windowId: string, url: string, clientSignal?: AbortSignal): Promise<boolean> {
		if (closed || !deps.inspectTargets || clientSignal?.aborted) return false;
		const rawTargets = deps.inspectTargets();
		if (!rawTargets || rawTargets.length === 0) return false;
		const peerUrls: string[] = [];
		const seen = new Set<string>();
		if (normalizedSelf) seen.add(normalizedSelf);
		for (const target of rawTargets) {
			const normalized = normalizeLoopbackPeerBase(target.url);
			if (!normalized || seen.has(normalized)) continue;
			seen.add(normalized);
			peerUrls.push(normalized);
		}
		if (peerUrls.length === 0) return false;

		const controller = new AbortController();
		const onClientAbort = () => controller.abort();
		clientSignal?.addEventListener("abort", onClientAbort, { once: true });
		const timer = io.setTimeout(() => controller.abort(), relayTimeoutMs);

		const body = JSON.stringify({ window: windowId, url, relay: false });
		let delivered = false;
		const queue = peerUrls.values();
		async function worker() {
			for (const peerBase of queue) {
				if (controller.signal.aborted) return;
				const result = await fetchJson(
					{
						url: "api/remote-window/navigate",
						base: peerBase,
						method: "POST",
						body,
						signal: controller.signal,
						timeoutMs: relayTimeoutMs,
						maxBytes: maxRelayResponseBytes,
					},
					io,
				);
				if (result.ok && isDeliveredPayload(result.value)) {
					delivered = true;
					controller.abort();
					return;
				}
			}
		}
		const run = Promise.allSettled(Array.from({ length: Math.min(maxRelayWorkers, peerUrls.length) }, worker));
		const tracked = { controller, promise: run };
		activeRelays.add(tracked);
		try {
			await run;
			return delivered;
		} finally {
			io.clearTimeout(timer);
			clientSignal?.removeEventListener("abort", onClientAbort);
			activeRelays.delete(tracked);
		}
	}

	return {
		subscribe(windowId, subscription) {
			if (!isRemoteWindowId(windowId)) return { ok: false, reason: "invalid_window" };
			if (closed) return { ok: false, reason: "closed" };
			let listeners = windows.get(windowId);
			if (!listeners) {
				listeners = new Set();
				windows.set(windowId, listeners);
			}
			listeners.add(subscription);
			return {
				ok: true,
				unsubscribe: () => {
					const current = windows.get(windowId);
					if (!current) return;
					current.delete(subscription);
					if (current.size === 0) windows.delete(windowId);
				},
			};
		},
		async navigate({ window: windowId, url, relay = true }, signal) {
			if (!isRemoteWindowId(windowId) || !isRemoteWindowTargetUrl(url)) {
				return { ok: false, reason: "invalid_request" };
			}
			if (closed) return { ok: true, delivered: false };
			if (deliverLocal(windowId, url)) return { ok: true, delivered: true };
			if (!relay) return { ok: true, delivered: false };
			return { ok: true, delivered: await relayToPeers(windowId, url, signal) };
		},
		async close() {
			if (closed) return;
			closed = true;
			for (const listeners of windows.values()) {
				for (const listener of [...listeners]) {
					try {
						listener.close();
					} catch {
						// Ignore sink shutdown errors.
					}
				}
			}
			windows.clear();
			const draining: Promise<unknown>[] = [];
			for (const relay of activeRelays) {
				relay.controller.abort();
				draining.push(relay.promise);
			}
			await Promise.allSettled(draining);
		},
	};
}
