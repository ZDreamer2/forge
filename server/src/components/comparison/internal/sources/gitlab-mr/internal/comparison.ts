import {
	GitOutputLimitError,
	type HistoricalRead,
	type RevisionLease,
	RevisionStoreError,
} from "../../../../../../lib/git/index.ts";
import type { RootedCodebase } from "../../../../../workspace-config/index.ts";
import type { RepositoryResolution } from "../../../../../workspace-repositories/index.ts";
import type { ComparisonSource, DiscoveredComparison } from "../../../comparison-source.ts";
import type { GitLabMrIdentity } from "../../../file-diff-result.ts";
import { createHistoricalComparison } from "../../../historical-comparison.ts";
import { discoverChanges, type HistoricalChange, HistoricalInventoryError } from "../../../historical-inventory.ts";
import { GitLabMrError } from "../../../source-errors.ts";
import type { createGitLabMrAcquisition, PinnedGitLabMr } from "./acquisition.ts";

interface Deps {
	readonly acquisition: ReturnType<typeof createGitLabMrAcquisition>;
	readonly workspaceRoot: string;
	readonly repositories: readonly RepositoryResolution[];
	readonly codebases: readonly RootedCodebase[];
}

function pinnedError(error: Error): Error {
	if (error instanceof RevisionStoreError || error instanceof HistoricalInventoryError) {
		return new GitLabMrError(error.message);
	}
	if (error instanceof GitOutputLimitError) return new GitLabMrError("The pinned Git output exceeded its size limit");
	return error;
}

async function withPinnedScope<T>(
	lease: RevisionLease,
	signal: AbortSignal,
	use: (scope: HistoricalRead) => Promise<T>,
): Promise<T> {
	try {
		return await lease.withScope(signal, use);
	} catch (error) {
		signal.throwIfAborted();
		throw error instanceof Error ? pinnedError(error) : error;
	}
}

export function createGitLabMrComparisonFactory({ acquisition, workspaceRoot, repositories, codebases }: Deps) {
	const opened = new WeakMap<
		DiscoveredComparison,
		{ readonly pinned: PinnedGitLabMr; readonly lease: RevisionLease }
	>();
	const treeContext = {
		root: workspaceRoot,
		repositories: repositories.filter((repository) => repository.status === "available"),
		codebases,
	};
	return ({ repositoryPath, iid }: { readonly repositoryPath: string; readonly iid: number }): ComparisonSource => ({
		async discover(signal, previous, invalidatePrevious) {
			const repository = treeContext.repositories.find(({ path }) => path === repositoryPath);
			if (!repository) throw new GitLabMrError("The selected repository is unavailable", true);
			const prior = previous ? opened.get(previous) : undefined;
			const sameSelection =
				prior?.pinned.repositoryPath === repositoryPath && prior.pinned.iid === iid ? prior : undefined;
			const pinned = await acquisition.resolveLatest(
				repositoryPath,
				iid,
				signal,
				sameSelection?.pinned,
				invalidatePrevious,
			);
			const samePin = sameSelection && acquisition.canReuse(sameSelection.pinned, pinned) ? sameSelection : undefined;
			if (previous && samePin?.lease.reusable) {
				await acquisition.revalidate(pinned, signal);
				if (samePin.lease.reusable) return previous;
			}
			// A failed object read means the alternate may have the commits but lack their contents.
			const lease = await acquisition.openRevisions(pinned, signal, {
				useLocalObjects: samePin?.lease.reusable !== false,
			});
			let changes: ReadonlyMap<string, HistoricalChange>;
			try {
				changes = await withPinnedScope(lease, signal, (scope) =>
					discoverChanges(scope, workspaceRoot, repositories, repository, signal),
				);
				signal.throwIfAborted();
			} catch (error) {
				try {
					await lease.retire();
				} catch (cause) {
					if (!(cause instanceof RevisionStoreError)) throw cause;
					throw new GitLabMrError(cause.message);
				}
				throw error;
			}
			const comparison: GitLabMrIdentity = Object.freeze({
				kind: "gitlab-mr",
				repository: repositoryPath,
				iid,
				versionId: pinned.versionId,
				base: pinned.base,
				head: pinned.head,
				...(pinned.mergeResult && { mergeResult: true as const }),
			});
			const discovery: DiscoveredComparison = {
				...createHistoricalComparison(
					changes,
					comparison,
					treeContext,
					(signal, use) => withPinnedScope(lease, signal, use),
					pinnedError,
				),
				retire: () => lease.retire(),
			};
			opened.set(discovery, { lease, pinned });
			return discovery;
		},
	});
}
