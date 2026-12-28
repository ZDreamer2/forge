import { realpath, stat } from "node:fs/promises";
import { type Discovery, discoverAgents, unavailable } from "./discover-agents.ts";
import { type HerdrCoreConfig, resolveEndpoint } from "./herdr-endpoint.ts";
import { readHerdrCore, sendHerdrCore } from "./herdr-rpc.ts";
import { sendAgentMessage, type WorkspaceAgentSendInput } from "./send-agent-message.ts";

export type WorkspaceAgents = Discovery & { readonly observedAt: string };

interface Deps {
	readonly root: string;
	readonly herdrCore: HerdrCoreConfig;
	readonly readCore?: typeof readHerdrCore;
	readonly sendCore?: typeof sendHerdrCore;
	readonly realpath?: (path: string) => Promise<string>;
	readonly isDirectory?: (path: string) => Promise<boolean>;
	readonly now?: () => number;
}

interface Scan {
	controller: AbortController;
	done: Promise<void>;
	waiters: Set<PromiseWithResolvers<WorkspaceAgents>>;
}

async function directory(path: string) {
	return stat(path).then(
		(info) => info.isDirectory(),
		() => false,
	);
}

export function createWorkspaceAgents(deps: Deps) {
	const now = deps.now ?? Date.now;
	const shutdown = new Error("Forge is shutting down");
	let cached: { at: number; value: WorkspaceAgents } | undefined;
	let running: Scan | undefined;
	let pending: Scan["waiters"] | undefined;
	let closing: Promise<void> | undefined;
	const stopping = new AbortController();
	const activeSends = new Set<Promise<unknown>>();
	const filesystemBlocked = new DOMException("Filesystem busy", "AbortError");
	let abandonedFilesystemOps = 0;

	// Healthy preflights may overlap. Once an uncancellable stat or realpath
	// outlives its caller, stop adding work to libuv until all such calls settle.
	async function guarded<T>(signal: AbortSignal, operation: () => Promise<T>) {
		signal.throwIfAborted();
		if (abandonedFilesystemOps) throw filesystemBlocked;
		const cancelled = Promise.withResolvers<never>();
		let settled = false;
		let abandoned = false;
		const onSettle = () => {
			settled = true;
			if (abandoned) abandonedFilesystemOps--;
		};
		const abort = () => {
			if (!settled) {
				abandoned = true;
				abandonedFilesystemOps++;
			}
			cancelled.reject(signal.reason);
		};
		signal.addEventListener("abort", abort, { once: true });
		try {
			const work = operation();
			work.then(onSettle, onSettle);
			return await Promise.race([work, cancelled.promise]);
		} finally {
			signal.removeEventListener("abort", abort);
		}
	}

	function endpoint(signal: AbortSignal) {
		if (abandonedFilesystemOps) throw filesystemBlocked;
		return resolveEndpoint(deps.herdrCore, process.getuid?.(), (path) =>
			guarded(signal, () => (deps.isDirectory ?? directory)(path)),
		);
	}

	function canonical(path: string, signal: AbortSignal) {
		return guarded(signal, () => (deps.realpath ?? realpath)(path));
	}

	async function sendWorkspaceAgentMessage(input: WorkspaceAgentSendInput, signal: AbortSignal) {
		if (closing) throw shutdown;
		const work = sendAgentMessage(
			{ root: deps.root, endpoint, realpath: canonical, sendCore: deps.sendCore ?? sendHerdrCore },
			input,
			signal,
			stopping.signal,
		);
		activeSends.add(work);
		try {
			return await work;
		} finally {
			activeSends.delete(work);
		}
	}

	async function observe(signal: AbortSignal): Promise<Discovery | undefined> {
		try {
			const path = await endpoint(signal);
			signal.throwIfAborted();
			const snapshot = await (deps.readCore ?? readHerdrCore)(path, signal);
			if (!snapshot) return unavailable("metadata_unavailable");
			return await discoverAgents(snapshot, deps.root, (path) => canonical(path, signal), signal);
		} catch (error) {
			// Another caller can abandon work after this scan starts. A guard
			// refusal says nothing about the core and must not enter the cache.
			if (error === filesystemBlocked) return undefined;
			return unavailable("core_unavailable");
		}
	}

	async function run({ controller, waiters }: Scan) {
		const timer = setTimeout(() => controller.abort(), 3000);
		try {
			const result = await observe(controller.signal);
			if (!waiters.size) return;
			const at = now();
			const completed = result && !controller.signal.aborted;
			const value = {
				...(completed ? result : unavailable("core_unavailable")),
				observedAt: new Date(at).toISOString(),
			};
			if (completed) cached = { at, value };
			for (const waiter of waiters) waiter.resolve(value);
		} catch (error) {
			for (const waiter of waiters) waiter.reject(error);
		} finally {
			clearTimeout(timer);
			running = undefined;
			if (pending) start(pending);
		}
	}

	function start(waiters: Scan["waiters"]) {
		pending = undefined;
		const scan = { waiters, controller: new AbortController(), done: Promise.resolve() };
		running = scan;
		scan.done = run(scan);
	}

	async function readWorkspaceAgents({ signal }: { signal: AbortSignal }): Promise<WorkspaceAgents> {
		if (closing) throw shutdown;
		signal.throwIfAborted();
		if (!running && cached) {
			const age = now() - cached.at;
			if (age >= 0 && age < 1000) return cached.value;
			cached = undefined;
		}
		// Never attach new readers to a socket being destroyed, even on budget expiry.
		let waiters: Scan["waiters"];
		if (!running) waiters = new Set();
		else if (!running.controller.signal.aborted) waiters = running.waiters;
		else {
			pending ??= new Set();
			waiters = pending;
		}
		const waiter = Promise.withResolvers<WorkspaceAgents>();
		waiters.add(waiter);
		function abort() {
			waiters.delete(waiter);
			waiter.reject(signal.reason);
			if (waiters.size) return;
			if (pending === waiters) pending = undefined;
			if (running?.waiters === waiters) running.controller.abort();
		}
		signal.addEventListener("abort", abort, { once: true });
		if (!running) start(waiters);
		try {
			return await waiter.promise;
		} finally {
			signal.removeEventListener("abort", abort);
		}
	}

	function close() {
		if (closing) return closing;
		closing = Promise.allSettled([running?.done, ...activeSends]).then(() => {});
		stopping.abort(shutdown);
		for (const group of [pending, running?.waiters]) {
			if (!group) continue;
			for (const waiter of group) waiter.reject(shutdown);
			group.clear();
		}
		pending = undefined;
		running?.controller.abort();
		return closing;
	}

	return { readWorkspaceAgents, sendWorkspaceAgentMessage, close };
}
