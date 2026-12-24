import type { CurrentIssueContext } from "../../current-issue/index.ts";
import {
	fetchPeerSummary,
	type PeerDependencies,
	type PeerResult,
	type WorkspaceSummary,
} from "./fetch-peer-summary.ts";
import type { OutgoingCommits } from "./workspace-summary.ts";

type Target = { readonly id: string; readonly name: string; readonly url: string };
type Options = { refresh: boolean; signal: AbortSignal };

export interface WorkspaceSummaries {
	readonly current: WorkspaceSummary;
	readonly servers: readonly (Target & PeerResult)[] | null;
}

interface Deps extends Partial<PeerDependencies> {
	selfUrl: string;
	inspectTargets(): readonly Target[] | null;
	inspectCurrentIssue(): CurrentIssueContext;
	readOutgoingCommits(options: Options): Promise<OutgoingCommits>;
}

export function createWorkspaceSummaries(deps: Deps) {
	const io: PeerDependencies = {
		fetch: deps.fetch ?? globalThis.fetch,
		setTimeout: deps.setTimeout ?? globalThis.setTimeout,
		clearTimeout: deps.clearTimeout ?? ((handle) => clearTimeout(handle as NodeJS.Timeout)),
	};
	const shutdown = new AbortController();
	const runs = new Set<Promise<WorkspaceSummaries>>();
	let closing: Promise<void> | undefined;

	async function collect(urls: Set<string>, controller: AbortController, parent: AbortSignal) {
		const results = new Map<string, PeerResult>();
		if (!urls.size) return results;
		const signal = AbortSignal.any([parent, controller.signal]);
		const queue = urls.values();
		async function worker() {
			for (const url of queue) {
				if (signal.aborted) return;
				const result = await fetchPeerSummary(url, signal, io);
				if (!signal.aborted) results.set(url, result);
			}
		}
		const timer = io.setTimeout(() => controller.abort(), 15_000);
		try {
			const workers = await Promise.allSettled(Array.from({ length: Math.min(4, urls.size) }, worker));
			const failed = workers.find((worker) => worker.status === "rejected");
			if (failed) throw failed.reason;
			return results;
		} finally {
			io.clearTimeout(timer);
		}
	}

	async function run({ refresh, signal }: Options): Promise<WorkspaceSummaries> {
		signal.throwIfAborted();
		const targets = deps.inspectTargets();
		// Both startup and selected-hub validation supply canonical trailing-slash URLs.
		const urls = new Set(targets?.map(({ url }) => url));
		urls.delete(deps.selfUrl);
		// Peer expiry must not cancel a queued local refresh.
		const peers = new AbortController();
		const local = deps.readOutgoingCommits({ refresh, signal });
		const remote = collect(urls, peers, signal);
		const [outgoingCommits, results] = await Promise.all([local, remote]).catch(async (error) => {
			peers.abort();
			await Promise.allSettled([local, remote]);
			throw error;
		});
		signal.throwIfAborted();
		const current = { currentIssue: deps.inspectCurrentIssue(), outgoingCommits };
		results.set(deps.selfUrl, { status: "available", summary: current, error: null });
		const expired: PeerResult = { status: "unavailable", summary: null, error: "Peer summary budget expired" };
		return {
			current,
			servers: targets?.map(({ id, name, url }) => ({ id, name, url, ...(results.get(url) ?? expired) })) ?? null,
		};
	}

	async function readWorkspaceSummaries({ refresh, signal }: Options) {
		shutdown.signal.throwIfAborted();
		const pending = run({ refresh, signal: AbortSignal.any([signal, shutdown.signal]) });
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

	return { readWorkspaceSummaries, close };
}
