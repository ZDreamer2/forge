import {
	type createLocalRevisions,
	GitOutputLimitError,
	type GitProcess,
	LocalRevisionError,
} from "../../../../../../lib/git/index.ts";
import type { RootedCodebase } from "../../../../../workspace-config/index.ts";
import {
	OutsideLiveRepositoryScope,
	type RepositoryResolution,
	requireLiveRepositoryRoot,
} from "../../../../../workspace-repositories/index.ts";
import type { ComparisonSource } from "../../../comparison-source.ts";
import type { GitCommitsIdentity } from "../../../file-diff-result.ts";
import { createHistoricalComparison } from "../../../historical-comparison.ts";
import { discoverChanges, HistoricalInventoryError } from "../../../historical-inventory.ts";
import type { GitCommitsSelection } from "../../../selection.ts";
import { LocalGitComparisonError } from "../../../source-errors.ts";

interface Deps {
	readonly git: GitProcess;
	readonly localRevisions: ReturnType<typeof createLocalRevisions>;
	readonly workspaceRoot: string;
	readonly repositories: readonly RepositoryResolution[];
	readonly codebases: readonly RootedCodebase[];
}

interface Input {
	readonly repository: Extract<RepositoryResolution, { status: "available" }>;
	readonly selection: GitCommitsSelection;
}

function localError(error: Error): Error {
	if (error instanceof LocalRevisionError || error instanceof HistoricalInventoryError) {
		return new LocalGitComparisonError(error.message);
	}
	if (error instanceof GitOutputLimitError) {
		return new LocalGitComparisonError("The local Git output exceeded its size limit");
	}
	return error;
}

async function withLocalErrors<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
	try {
		return await read();
	} catch (error) {
		signal.throwIfAborted();
		throw error instanceof Error ? localError(error) : error;
	}
}

export function createGitCommitsComparisonFactory({
	git,
	localRevisions,
	workspaceRoot,
	repositories,
	codebases,
}: Deps) {
	const treeContext = {
		root: workspaceRoot,
		repositories: repositories.filter((repository) => repository.status === "available"),
		codebases,
	};
	const probe: GitProcess = (cwd, args, options) =>
		git(cwd, args, { ...options, revisionScope: true, localOnly: true });

	async function liveRoot(path: string, signal: AbortSignal): Promise<string> {
		try {
			return await requireLiveRepositoryRoot(workspaceRoot, repositories, path, probe, signal, {
				allowDeclaredAlias: true,
			});
		} catch (error) {
			signal.throwIfAborted();
			if (
				error instanceof OutsideLiveRepositoryScope ||
				(error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR"))
			) {
				throw new LocalGitComparisonError("The declared repository location changed", true);
			}
			throw new LocalGitComparisonError("The declared repository location could not be checked");
		}
	}

	return ({ repository, selection }: Input): ComparisonSource => ({
		async discover(signal) {
			const root = await liveRoot(repository.path, signal);
			const pin = await withLocalErrors(signal, () => localRevisions.resolve(root, selection, signal));
			const changes = await withLocalErrors(signal, () =>
				localRevisions.withScope(root, pin, signal, (scope) =>
					discoverChanges(scope, workspaceRoot, repositories, repository, signal),
				),
			);
			signal.throwIfAborted();
			const comparison: GitCommitsIdentity = Object.freeze({
				kind: "git-commits",
				repository: repository.path,
				...pin,
			});
			return createHistoricalComparison(
				changes,
				comparison,
				treeContext,
				async (readSignal, use) => {
					const root = await liveRoot(repository.path, readSignal);
					return withLocalErrors(readSignal, () => localRevisions.withScope(root, pin, readSignal, use));
				},
				localError,
			);
		},
	});
}
