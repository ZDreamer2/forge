import { realpath, stat } from "node:fs/promises";
import { type Discovery, discoverAgents, unavailable } from "./discover-agents.ts";
import { type HerdrCoreConfig, resolveEndpoint } from "./herdr-endpoint.ts";
import { readHerdrCore } from "./herdr-rpc.ts";

export type WorkspaceAgents = Discovery & { readonly observedAt: string };

interface Deps {
	readonly root: string;
	readonly herdrCore: HerdrCoreConfig;
	readonly readCore?: typeof readHerdrCore;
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
	let filesystemBusy = false;

	// stat and realpath cannot be cancelled. Detach on abort, but keep the one
	// filesystem slot occupied until settlement so polling cannot exhaust libuv.
	async function guarded<T>(signal: AbortSignal, operation: () => Promise<T>) {
		signal.throwIfAborted();
		const cancelled = Promise.withResolvers<never>();
		const abort = () => cancelled.reject(signal.reason);
		signal.addEventListener("abort", abort, { once: true });
		try {
			const work = operation();
			filesystemBusy = true;
			return await Promise.race([
				work.finally(() => {
					filesystemBusy = false;
				}),
				cancelled.promise,
			]);
		} finally {
			signal.removeEventListener("abort", abort);
		}
	}

	async function observe(signal: AbortSignal): Promise<Discovery> {
		try {
			const path = await resolveEndpoint(deps.herdrCore, process.getuid?.(), (path) =>
				guarded(signal, () => (deps.isDirectory ?? directory)(path)),
			);
			signal.throwIfAborted();
			const snapshot = await (deps.readCore ?? readHerdrCore)(path, signal);
			if (!snapshot) return unavailable("metadata_unavailable");
			return await discoverAgents(snapshot, deps.root, (path) =>
				guarded(signal, () => (deps.realpath ?? realpath)(path)),
			);
		} catch {
			return unavailable("core_unavailable");
		}
	}

	async function run({ controller, waiters }: Scan) {
		const timer = setTimeout(() => controller.abort(), 3000);
		try {
			const blocked = filesystemBusy;
			const result = blocked ? undefined : await observe(controller.signal);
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
		closing = running?.done ?? Promise.resolve();
		for (const group of [pending, running?.waiters]) {
			if (!group) continue;
			for (const waiter of group) waiter.reject(shutdown);
			group.clear();
		}
		pending = undefined;
		running?.controller.abort();
		return closing;
	}

	return { readWorkspaceAgents, close };
}
