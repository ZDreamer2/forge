type Deps<T> = {
	collect: (signal: AbortSignal) => Promise<T>;
	timeoutMs?: number;
};

export function createCollection<T>({ collect, timeoutMs = 30_000 }: Deps<T>) {
	let accepting = true;
	let retained: { value: T } | undefined;
	let active: { controller: AbortController; promise: Promise<T> } | undefined;
	return {
		collect(refresh = false): Promise<T> {
			if (!accepting) return Promise.reject(new Error("Forge is shutting down"));
			if (active) return active.promise;
			if (!refresh && retained) return Promise.resolve(retained.value);
			retained = undefined;
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(new Error("Workspace collection timed out")), timeoutMs);
			const promise = Promise.resolve()
				.then(() => collect(controller.signal))
				.then((value) => {
					controller.signal.throwIfAborted();
					retained = { value };
					return value;
				})
				.finally(() => {
					clearTimeout(timer);
					active = undefined;
				});
			active = { controller, promise };
			return promise;
		},
		async close(): Promise<void> {
			accepting = false;
			retained = undefined;
			const pending = active;
			pending?.controller.abort(new Error("Forge is shutting down"));
			await pending?.promise.catch(() => {});
		},
	};
}
