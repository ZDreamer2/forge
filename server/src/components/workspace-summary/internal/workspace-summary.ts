import type { GitProcess } from "../../../lib/git/index.ts";
import type { RepositoryResolution } from "../../workspace-repositories/index.ts";
import { type OutgoingRepository, observeRepository } from "./outgoing-commits.ts";

export interface OutgoingCommits {
	readonly observedAt: string;
	readonly max: number | null;
	readonly repositories: readonly OutgoingRepository[];
}

interface Deps {
	readonly root: string;
	readonly repositories: readonly RepositoryResolution[];
	readonly git: GitProcess;
	readonly now?: () => number;
	readonly setTimeout?: (callback: () => void, delay: number) => unknown;
	readonly clearTimeout?: (handle: unknown) => void;
}

interface Waiter {
	resolve(result: OutgoingCommits): void;
	reject(error: unknown): void;
}

interface Scan {
	waiters: Set<Waiter>;
	controller: AbortController;
	done: Promise<void>;
}

export function createWorkspaceSummary(deps: Deps) {
	const now = deps.now ?? Date.now;
	const schedule = deps.setTimeout ?? globalThis.setTimeout;
	const clear = deps.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as NodeJS.Timeout));
	const paths = deps.repositories.filter((repo) => repo.status === "available").map((repo) => repo.path);
	let cached: { at: number; value: OutgoingCommits } | undefined;
	let running: Scan | undefined;
	let pending: Set<Waiter> | undefined;
	let closing: Promise<void> | undefined;
	const shutdown = new Error("Forge is shutting down");

	async function run({ waiters, controller }: Scan) {
		const { signal } = controller;
		const repositories: OutgoingRepository[] = paths.map((path) => ({
			path,
			status: "unavailable",
			reason: "unavailable",
		}));
		const queue = paths.entries();
		async function worker() {
			for (const [index, path] of queue) {
				if (signal.aborted) return;
				const entry = await observeRepository(deps, path, signal);
				if (!signal.aborted) repositories[index] = entry;
			}
		}

		try {
			const timer = schedule(() => controller.abort(), 15_000);
			try {
				// Git may still be reaping process groups after the first worker rejects.
				const workers = await Promise.allSettled(Array.from({ length: Math.min(4, paths.length) }, worker));
				const failed = workers.find((result) => result.status === "rejected");
				if (failed && !signal.aborted) throw failed.reason;
			} finally {
				clear(timer);
			}
			// Only a budget expiry leaves subscribers on an aborted scan.
			if (!waiters.size) return;
			let max: number | null = paths.length ? null : 0;
			for (const repo of repositories) {
				if (repo.status === "available") max = Math.max(max ?? 0, repo.count);
			}
			const at = now();
			const value = { observedAt: new Date(at).toISOString(), max, repositories };
			if (!signal.aborted) cached = { at, value };
			for (const waiter of waiters) waiter.resolve(value);
		} catch (error) {
			for (const waiter of waiters) waiter.reject(error);
		} finally {
			running = undefined;
			if (pending) start(pending);
		}
	}

	function start(waiters: Set<Waiter>) {
		pending = undefined;
		const scan = { waiters, controller: new AbortController(), done: Promise.resolve() };
		running = scan;
		scan.done = run(scan);
	}

	async function readOutgoingCommits({
		refresh,
		signal,
	}: {
		refresh: boolean;
		signal: AbortSignal;
	}): Promise<OutgoingCommits> {
		if (closing) throw shutdown;
		signal.throwIfAborted();
		if (!running && !refresh && cached) {
			const age = now() - cached.at;
			if (age >= 0 && age < 15_000) return cached.value;
		}
		// A refresh needs work started after admission. Never attach a new caller to a cancelled scan.
		let waiters: Set<Waiter>;
		if (!running) waiters = new Set();
		else if (!refresh && running.waiters.size) waiters = running.waiters;
		else {
			pending ??= new Set();
			waiters = pending;
		}
		const waiter = Promise.withResolvers<OutgoingCommits>();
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

	return { readOutgoingCommits, close };
}
