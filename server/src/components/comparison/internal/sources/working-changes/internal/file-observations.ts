import {
	baselineBlobSize,
	GitOutputLimitError,
	preflightRepository,
	readBaselineBlob,
} from "../../../../../../lib/git/index.ts";
import type { MaterializedComparison, ScopedMaterializedComparison } from "../../../comparison-source.ts";
import { withFileObservations } from "../../../file-observation.ts";
import { createCurrentPath, readBoundedRegularFile, validateRepositoryIdentity } from "./current-path.ts";
import type { FileContentDeps } from "./file-content.ts";
import type { Descriptor } from "./types.ts";

// A reader can stop waiting without cancelling the session's shared probe.
async function waitForPreflight(probe: Promise<void>, signal: AbortSignal) {
	const cancelled = Promise.withResolvers<never>();
	const abort = () => cancelled.reject(signal.reason);
	signal.addEventListener("abort", abort, { once: true });
	try {
		if (signal.aborted) abort();
		await Promise.race([probe, cancelled.promise]);
		signal.throwIfAborted();
	} finally {
		signal.removeEventListener("abort", abort);
	}
}

export function createFileObservations(deps: FileContentDeps) {
	const currentPath = createCurrentPath(deps);
	return async function withObservations<T>(
		materialized: MaterializedComparison,
		signal: AbortSignal,
		use: (comparison: ScopedMaterializedComparison) => Promise<T>,
	): Promise<T> {
		const descriptors = deps.descriptors.get(materialized.tree);
		function descriptor(path: string) {
			const item = descriptors?.get(path);
			if (!item) throw new Error("Missing file descriptor");
			return item;
		}
		const controller = new AbortController();
		const session = AbortSignal.any([signal, controller.signal]);
		const probes = new Map<string, Promise<void>>();
		async function baseline({ repository, change }: Descriptor, readSignal: AbortSignal) {
			await validateRepositoryIdentity(deps, repository, readSignal);
			session.throwIfAborted();
			readSignal.throwIfAborted();
			const root = repository.gitRoot;
			let probe = probes.get(root);
			if (!probe) {
				probe = preflightRepository(deps.git, root, session);
				probes.set(root, probe);
			}
			await waitForPreflight(probe, readSignal);
			return [deps.git, root, change.baseline.oid, change.from ?? change.path, change.oldMode] as const;
		}
		async function current({ repository }: Descriptor, path: string, readSignal: AbortSignal) {
			const file = await currentPath(repository, path, readSignal);
			if (!file.stat.isFile()) throw new Error("Current side changed kind");
			return file;
		}
		try {
			return await withFileObservations(signal, (scope) => {
				const comparison = scope(materialized, {
					async size(node, side, signal) {
						const item = descriptor(node.path);
						if (side === "base") return baselineBlobSize(...(await baseline(item, signal)), signal);
						return (await current(item, node.path, signal)).stat.size;
					},
					async read(node, side, maxBytes, signal) {
						const item = descriptor(node.path);
						if (side === "base") return readBaselineBlob(...(await baseline(item, signal)), maxBytes, signal);
						const { target, stat } = await current(item, node.path, signal);
						const bytes = stat.size > maxBytes ? null : await readBoundedRegularFile(target, stat, maxBytes, signal);
						if (!bytes) throw new GitOutputLimitError("Current file exceeds limit");
						return bytes;
					},
				});
				return use(comparison);
			});
		} finally {
			controller.abort();
			await Promise.allSettled(probes.values());
		}
	};
}
