import type { JsonFetchDependencies } from "../../../lib/json-fetch/index.ts";
import { fetchPeerAgents, type PeerResult } from "./fetch-peer-agents.ts";
import type { WorkspaceAgents } from "./workspace-agents.ts";

type Target = { readonly id: string; readonly name: string; readonly url: string };
type Options = { signal: AbortSignal };

export interface CrossWorkspaceAgents {
	readonly current: WorkspaceAgents;
	readonly servers: readonly (Target & PeerResult)[] | null;
}

interface Deps extends Partial<JsonFetchDependencies> {
	selfUrl: string;
	inspectTargets(): readonly Target[] | null;
	readWorkspaceAgents(options: Options): Promise<WorkspaceAgents>;
}

export function createCrossWorkspaceAgents(deps: Deps) {
	const io: JsonFetchDependencies = {
		fetch: deps.fetch ?? globalThis.fetch,
		setTimeout: deps.setTimeout ?? globalThis.setTimeout,
		clearTimeout: deps.clearTimeout ?? ((handle) => clearTimeout(handle as NodeJS.Timeout)),
	};
	const shutdown = new AbortController();
	const runs = new Set<Promise<CrossWorkspaceAgents>>();
	let closing: Promise<void> | undefined;

	async function collect(urls: Set<string>, controller: AbortController, parent: AbortSignal) {
		const results = new Map<string, PeerResult>();
		if (!urls.size) return results;
		const signal = AbortSignal.any([parent, controller.signal]);
		const queue = urls.values();
		async function worker() {
			for (const url of queue) {
				if (signal.aborted) return;
				const result = await fetchPeerAgents(url, signal, io);
				if (!signal.aborted) results.set(url, result);
			}
		}
		const timer = io.setTimeout(() => controller.abort(), 10_000);
		try {
			const workers = await Promise.allSettled(Array.from({ length: Math.min(4, urls.size) }, worker));
			const failed = workers.find((worker) => worker.status === "rejected");
			if (failed) throw failed.reason;
			return results;
		} finally {
			io.clearTimeout(timer);
		}
	}

	async function run(signal: AbortSignal): Promise<CrossWorkspaceAgents> {
		signal.throwIfAborted();
		const targets = deps.inspectTargets();
		// Startup and hub validation supply canonical trailing-slash URLs, not core identities.
		const urls = new Set(targets?.map(({ url }) => url));
		urls.delete(deps.selfUrl);
		const peers = new AbortController();
		const local = deps.readWorkspaceAgents({ signal });
		const remote = collect(urls, peers, signal);
		const [current, results] = await Promise.all([local, remote]).catch(async (error) => {
			peers.abort();
			await Promise.allSettled([local, remote]);
			throw error;
		});
		signal.throwIfAborted();
		results.set(deps.selfUrl, { status: "available", observation: current, error: null });
		const expired: PeerResult = { status: "unavailable", observation: null, error: "Peer agent budget expired" };
		return {
			current,
			servers: targets?.map(({ id, name, url }) => ({ id, name, url, ...(results.get(url) ?? expired) })) ?? null,
		};
	}

	async function readCrossWorkspaceAgents({ signal }: Options) {
		shutdown.signal.throwIfAborted();
		const pending = run(AbortSignal.any([signal, shutdown.signal]));
		runs.add(pending);
		try {
			return await pending;
		} finally {
			runs.delete(pending);
		}
	}

	function close() {
		if (closing) return closing;
		closing = Promise.allSettled(runs).then(() => undefined);
		shutdown.abort(new Error("Forge is shutting down"));
		return closing;
	}

	return { readCrossWorkspaceAgents, close };
}
