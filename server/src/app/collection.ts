import { type ComparisonSelection, comparisonSelectionKey, GitLabMrError } from "../components/comparison/index.ts";

type Deps<T> = {
	collect: (
		signal: AbortSignal,
		selection: ComparisonSelection,
		previous?: T,
		invalidatePrevious?: () => void,
	) => Promise<T>;
	retire?: (value: T) => Promise<void> | undefined;
	timeoutMs?: number;
};

type Entry<T> = {
	kind: ComparisonSelection["kind"];
	retained?: { value: T };
	active?: { controller: AbortController; promise: Promise<T> };
};

const capacity = 16;
const mrCapacity = 4;

export function createCollection<T>({ collect, retire, timeoutMs = 30_000 }: Deps<T>) {
	let accepting = true;
	const entries = new Map<string, Entry<T>>();
	const retirements = new Set<Promise<void>>();
	let retirementFailed = false;
	let closing: Promise<void> | undefined;

	function release(entry: Entry<T>) {
		const retained = entry.retained;
		entry.retained = undefined;
		if (retained) releaseValue(retained.value);
	}

	function releaseValue(value: T) {
		const pending = retire?.(value);
		if (!pending) return;
		const tracked = pending.catch(() => {
			retirementFailed = true;
		});
		retirements.add(tracked);
		void tracked.then(() => retirements.delete(tracked));
	}

	function collectSelection(requested: ComparisonSelection, refresh = false): Promise<T> {
		if (!accepting) return Promise.reject(new Error("Forge is shutting down"));
		const selection = { ...requested };
		const key = comparisonSelectionKey(selection);
		const isMr = selection.kind === "gitlab-mr";
		let entry = entries.get(key);
		if (!refresh && entry?.retained) return Promise.resolve(entry.retained.value);
		if (entry?.active) return entry.active.promise;
		if (!entry) {
			const mrFull = isMr && [...entries.values()].filter(({ kind }) => kind === "gitlab-mr").length >= mrCapacity;
			if (mrFull || entries.size >= capacity) {
				const settled = [...entries].find(
					([, candidate]) => !candidate.active && (!mrFull || candidate.kind === "gitlab-mr"),
				);
				if (!settled) {
					const message = "Comparison discovery capacity is exhausted";
					return Promise.reject(isMr ? new GitLabMrError(message) : new Error(message));
				}
				entries.delete(settled[0]);
				release(settled[1]);
			}
			entry = { kind: selection.kind };
			entries.set(key, entry);
		}
		const owned = entry;
		if (!isMr) release(owned);
		const previous = owned.retained;
		const controller = new AbortController();
		const timeout = isMr
			? new GitLabMrError("GitLab merge request discovery timed out")
			: new Error("Workspace collection timed out");
		const timer = setTimeout(() => controller.abort(timeout), timeoutMs);
		const invalidatePrevious = () => {
			if (owned.retained === previous) release(owned);
		};
		const promise = Promise.resolve()
			.then(() => {
				controller.signal.throwIfAborted();
				return collect(controller.signal, selection, previous?.value, invalidatePrevious);
			})
			.then((value) => {
				const reused = previous !== undefined && value === previous.value;
				if (controller.signal.aborted) {
					if (!reused) releaseValue(value);
					controller.signal.throwIfAborted();
				}
				if (reused && owned.retained !== previous)
					throw new GitLabMrError("The previous GitLab binding is unavailable");
				if (!reused) {
					release(owned);
					owned.retained = { value };
				}
				return value;
			})
			.catch((error: unknown) => {
				if (error instanceof GitLabMrError && error.invalidatesPrevious) invalidatePrevious();
				throw error;
			})
			.finally(() => {
				clearTimeout(timer);
				owned.active = undefined;
				if (!owned.retained) entries.delete(key);
			});
		owned.active = { controller, promise };
		return promise;
	}

	return {
		collect: collectSelection,
		close(): Promise<void> {
			if (closing) return closing;
			accepting = false;
			const active = [...entries.values()].flatMap((entry) => (entry.active ? [entry.active] : []));
			for (const entry of active) entry.controller.abort(new Error("Forge is shutting down"));
			for (const entry of entries.values()) release(entry);
			closing = (async () => {
				await Promise.allSettled(active.map((entry) => entry.promise));
				await Promise.all(retirements);
				entries.clear();
				if (retirementFailed) throw new Error("Comparison storage cleanup failed");
			})();
			return closing;
		},
	};
}
