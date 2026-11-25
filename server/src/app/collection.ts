import { type ComparisonSelection, comparisonSelectionKey } from "../components/comparison/index.ts";

type Deps<T> = {
	collect: (signal: AbortSignal, selection: ComparisonSelection) => Promise<T>;
	timeoutMs?: number;
};

type Entry<T> = {
	retained?: { value: T };
	active?: { controller: AbortController; promise: Promise<T> };
};

export function createCollection<T>({ collect, timeoutMs = 30_000 }: Deps<T>) {
	let accepting = true;
	const entries = new Map<string, Entry<T>>();
	const capacity = 16;

	function collectSelection(requested: ComparisonSelection, refresh = false): Promise<T> {
		if (!accepting) return Promise.reject(new Error("Forge is shutting down"));
		const selection = { ...requested };
		const key = comparisonSelectionKey(selection);
		let entry = entries.get(key);
		if (entry?.active) return entry.active.promise;
		if (!refresh && entry?.retained) return Promise.resolve(entry.retained.value);
		if (!entry) {
			if (entries.size >= capacity) {
				const settled = [...entries].find(([, candidate]) => !candidate.active);
				if (!settled) return Promise.reject(new Error("Comparison discovery capacity is exhausted"));
				entries.delete(settled[0]);
			}
			entry = {};
			entries.set(key, entry);
		}
		const owned = entry;
		owned.retained = undefined;
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(new Error("Workspace collection timed out")), timeoutMs);
		const promise = Promise.resolve()
			.then(() => {
				controller.signal.throwIfAborted();
				return collect(controller.signal, selection);
			})
			.then((value) => {
				controller.signal.throwIfAborted();
				owned.retained = { value };
				return value;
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
		async close(): Promise<void> {
			accepting = false;
			const active = [...entries.values()].flatMap((entry) => (entry.active ? [entry.active] : []));
			for (const entry of active) entry.controller.abort(new Error("Forge is shutting down"));
			await Promise.allSettled(active.map((entry) => entry.promise));
			entries.clear();
		},
	};
}
