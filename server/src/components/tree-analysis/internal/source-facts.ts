import type { AnalysisNode, AnalysisTree } from "../../workspace-tree/index.ts";
import type { FileSizeObservation, FileTextObservation, ObservationSide, TreeSourceFacts } from "./annotation-hook.ts";

type SourceText =
	| Exclude<FileTextObservation, { reason: "budget_exceeded" | "binary" | "encoding" }>
	| { readonly kind: "unavailable"; readonly reason: "binary" | "encoding"; readonly bytes?: number };
export interface SourceOptions {
	readonly signal: AbortSignal;
	readonly synthetic: boolean;
	currentByteSize(node: AnalysisNode, signal: AbortSignal): Promise<number>;
	byteSize(node: AnalysisNode, side: ObservationSide, signal: AbortSignal): Promise<FileSizeObservation>;
	readText(
		node: AnalysisNode,
		side: ObservationSide,
		options: { signal: AbortSignal; maxBytes: number },
	): Promise<SourceText>;
}
interface Deps extends SourceOptions {
	readonly tree: AnalysisTree;
	readonly checkActive: () => void;
}
const defaults = { maxTextBytesPerRun: 16 * 1024 * 1024, maxTextReadsPerRun: 256 };
const fileLimit = 1024 * 1024;
const exhausted = { kind: "unavailable", reason: "budget_exceeded" } as const;
const tooLarge = (limitBytes: number) => ({ kind: "unavailable", reason: "too_large", limitBytes }) as const;

// A hook may finish without awaiting all its probes. Observe late rejections without
// changing the promise (including its identity) returned to the hook.
function observed<T>(pending: Promise<T>): Promise<T> {
	pending.catch(() => {});
	return pending;
}

function createQueue(signal: AbortSignal) {
	type Task = { order: number; start(): void; reject(reason: unknown): void; next?: Task };
	type Queue = { head?: Task; tail?: Task };
	const sizes: Queue = {};
	const texts: Queue = {};
	let order = 0;
	let running = 0;
	let reading = false;
	function pump() {
		while (!signal.aborted && running < 2) {
			// Pick the oldest eligible probe without scanning a blocked text backlog.
			const queue = !reading && texts.head && (!sizes.head || texts.head.order < sizes.head.order) ? texts : sizes;
			const task = queue.head;
			if (!task) break;
			queue.head = task.next;
			if (!queue.head) queue.tail = undefined;
			task.start();
		}
	}
	signal.addEventListener(
		"abort",
		() => {
			for (const queue of [sizes, texts]) {
				for (let task = queue.head; task; task = task.next) task.reject(signal.reason);
				queue.head = queue.tail = undefined;
			}
		},
		{ once: true },
	);
	return function schedule<T>(text: boolean, work: () => Promise<T>): Promise<T> {
		const { promise, resolve, reject } = Promise.withResolvers<T>();
		async function start() {
			running++;
			if (text) reading = true;
			try {
				// Publish the pending cache entry before invoking the source.
				await Promise.resolve();
				signal.throwIfAborted();
				const value = await work();
				signal.throwIfAborted();
				resolve(value);
			} catch (cause) {
				reject(cause);
			} finally {
				running--;
				if (text) reading = false;
				pump();
			}
		}
		const queue = text ? texts : sizes;
		const task = { order: order++, start, reject };
		if (queue.tail) queue.tail.next = task;
		else queue.head = task;
		queue.tail = task;
		pump();
		return observed(promise);
	};
}

interface TextState {
	tooLargeAt: number;
	result?: FileTextObservation;
	bytes?: number;
	pending?: Promise<FileTextObservation>;
}

export function createSourceFacts(deps: Deps, limits = defaults) {
	const controller = new AbortController();
	const signal = AbortSignal.any([deps.signal, controller.signal]);
	const schedule = createQueue(signal);
	const errors = new Set<unknown>();
	const current = new Map<AnalysisNode, Promise<number>>();
	const sizes = {
		base: new Map<AnalysisNode, Promise<FileSizeObservation>>(),
		current: new Map<AnalysisNode, Promise<FileSizeObservation>>(),
	};
	const texts = { base: new Map<AnalysisNode, TextState>(), current: new Map<AnalysisNode, TextState>() };
	let remaining = limits.maxTextBytesPerRun;
	let attempts = 0;

	async function probe<T>(read: () => Promise<T>) {
		try {
			return await read();
		} catch (cause) {
			if (!signal.aborted) errors.add(cause);
			throw cause;
		}
	}
	function validate(node: AnalysisNode, side: ObservationSide) {
		if (!node || deps.tree.nodes.get(node.path) !== node || (side !== "base" && side !== "current"))
			throw new TypeError("Observation requires a node in this run and a valid side");
		if (deps.synthetic) return { kind: "unavailable", reason: "synthetic" } as const;
		if (!node[side]) return { kind: "unavailable", reason: "absent" } as const;
		if (node[side].kind !== "file") return { kind: "unavailable", reason: "non_file" } as const;
	}

	function read(
		node: AnalysisNode,
		side: ObservationSide,
		limit: number,
		state: TextState,
	): Promise<FileTextObservation> {
		signal.throwIfAborted();
		if (limit <= state.tooLargeAt || (state.bytes !== undefined && limit < state.bytes))
			return Promise.resolve(tooLarge(limit));
		if (state.result) return Promise.resolve(state.result);
		// A smaller in-flight request may only establish a lower bound. Recheck
		// after settlement rather than sharing its caller-specific refusal.
		if (state.pending) return state.pending.then(() => read(node, side, limit, state));
		function available() {
			return (
				attempts < limits.maxTextReadsPerRun &&
				(remaining > 0 || limit === 0) &&
				Math.min(limit, remaining) > state.tooLargeAt
			);
		}
		if (!available()) return Promise.resolve(exhausted);
		state.pending = schedule<FileTextObservation>(true, async () => {
			// Only one text read runs at a time: charge actual payload, never
			// speculative reservations for siblings waiting in the queue.
			if (!available()) return exhausted;
			const maxBytes = Math.min(limit, remaining);
			attempts++;
			const result = await probe(() => deps.readText(node, side, { signal, maxBytes }));
			if (result.kind === "text") {
				remaining -= result.bytes;
				state.bytes = result.bytes;
				state.result = result;
			} else if (result.reason === "too_large") {
				state.tooLargeAt = maxBytes;
				return maxBytes < limit ? exhausted : tooLarge(limit);
			} else if (result.reason === "binary" || result.reason === "encoding") {
				remaining -= result.bytes ?? maxBytes;
				if (result.bytes !== undefined) state.bytes = result.bytes;
				state.result = { kind: "unavailable", reason: result.reason };
			} else state.result = result;
			return state.result;
		});
		state.pending.then(
			() => {
				delete state.pending;
			},
			() => {},
		);
		return state.pending;
	}
	const facts: TreeSourceFacts = {
		synthetic: deps.synthetic,
		currentByteSize(node) {
			deps.checkActive();
			if (!node || deps.tree.nodes.get(node.path) !== node || node.current?.kind !== "file")
				return observed(Promise.reject(new TypeError("Size lookup requires a current regular file in this run")));
			let pending = current.get(node);
			if (!pending) {
				pending = schedule(false, () => probe(() => deps.currentByteSize(node, signal)));
				current.set(node, pending);
			}
			return pending;
		},
		byteSize(node, side) {
			deps.checkActive();
			try {
				const unavailable = validate(node, side);
				if (unavailable) return Promise.resolve(unavailable);
				let pending = sizes[side].get(node);
				if (!pending) {
					pending = schedule(false, () => probe(() => deps.byteSize(node, side, signal)));
					sizes[side].set(node, pending);
				}
				return pending;
			} catch (error) {
				return observed(Promise.reject(error));
			}
		},
		readText(node, side, options) {
			deps.checkActive();
			try {
				const maxBytes = options?.maxBytes === undefined ? fileLimit : options.maxBytes;
				if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new TypeError("Invalid maxBytes");
				const unavailable = validate(node, side);
				if (unavailable) return Promise.resolve(unavailable);
				if (node.statistics?.binary) return Promise.resolve({ kind: "unavailable", reason: "binary" });
				const state = texts[side].get(node) ?? { tooLargeAt: -1 };
				texts[side].set(node, state);
				return observed(read(node, side, Math.min(fileLimit, maxBytes), state));
			} catch (error) {
				return observed(Promise.reject(error));
			}
		},
	};
	return {
		facts,
		isSourceError: (cause: unknown) => errors.has(cause),
		close() {
			controller.abort();
			current.clear();
			errors.clear();
			for (const side of ["base", "current"] as const) {
				sizes[side].clear();
				texts[side].clear();
			}
		},
	};
}
