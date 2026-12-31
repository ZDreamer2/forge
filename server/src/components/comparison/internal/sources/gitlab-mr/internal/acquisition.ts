import { type createRevisionStore, type GitProcess, RevisionStoreError } from "../../../../../../lib/git/index.ts";
import {
	gitLabProjectApiUrl,
	gitLabRequest,
	isFullGitSha,
	isPositiveSafeInteger,
	type ProjectBinding,
	parseGitLabOrigin,
	parseLatestSavedVersion,
} from "../../../../../gitlab-access/index.ts";
import type { RepositoryResolution } from "../../../../../workspace-repositories/index.ts";
import { GitLabMrError } from "../../../source-errors.ts";
import { approvedProject, resolveProjectLink } from "./project.ts";

export interface PinnedGitLabMr {
	readonly repositoryPath: string;
	readonly projectPath: string;
	readonly iid: number;
	readonly versionId: number;
	readonly base: string;
	readonly head: string;
	readonly start?: string;
	readonly mergeResult?: true;
}

interface Deps {
	origin: string;
	token: string;
	workspaceRoot: string;
	repositories: readonly RepositoryResolution[];
	git: GitProcess;
	revisionStore: ReturnType<typeof createRevisionStore>;
	fetch?: typeof fetch;
	metadataTimeoutMs?: number;
	metadataMaxBytes?: number;
}

const metadataError = "GitLab merge request version metadata is unavailable";

export function createGitLabMrAcquisition({
	origin,
	token,
	workspaceRoot,
	repositories,
	git,
	revisionStore,
	fetch = globalThis.fetch,
	metadataTimeoutMs = 5000,
	metadataMaxBytes = 64 * 1024,
}: Deps) {
	let server: URL;
	try {
		server = parseGitLabOrigin(origin);
	} catch {
		throw new TypeError("GitLab metadata needs an HTTPS origin");
	}
	if (
		!isPositiveSafeInteger(metadataMaxBytes) ||
		!isPositiveSafeInteger(metadataTimeoutMs) ||
		metadataTimeoutMs > 2_147_483_647
	) {
		throw new TypeError("Invalid GitLab metadata bounds");
	}
	const projects = new WeakMap<PinnedGitLabMr, ProjectBinding>();

	function bindingsMatch(left: ProjectBinding, right: ProjectBinding) {
		return (
			left.repositoryPath === right.repositoryPath &&
			left.gitRoot === right.gitRoot &&
			left.projectPath === right.projectPath &&
			left.remote.url === right.remote.url
		);
	}

	function sameBinding(left: PinnedGitLabMr, right: PinnedGitLabMr) {
		const previous = projects.get(left);
		const current = projects.get(right);
		return previous !== undefined && current !== undefined && bindingsMatch(previous, current);
	}

	async function revisionInput(pinned: PinnedGitLabMr, signal: AbortSignal, { useLocalObjects = true } = {}) {
		signal.throwIfAborted();
		const binding = projects.get(pinned);
		if (!binding) throw new GitLabMrError("Unknown pinned GitLab merge request version");
		const live = await approvedProject(server, workspaceRoot, repositories, binding.repositoryPath, git, signal);
		if (!bindingsMatch(binding, live)) {
			throw new GitLabMrError("The declared GitLab origin changed after version discovery", true);
		}
		return {
			checkout: useLocalObjects ? live.gitRoot : undefined,
			remote: binding.remote,
			base: pinned.base,
			head: pinned.head,
			signal,
		};
	}

	async function translateStoreFailure<T>(run: () => Promise<T>): Promise<T> {
		try {
			return await run();
		} catch (error) {
			if (error instanceof RevisionStoreError) throw new GitLabMrError(error.message);
			throw error;
		}
	}

	return {
		resolveLink: (url: string, signal: AbortSignal) =>
			resolveProjectLink(server, workspaceRoot, repositories, git, url, signal),
		canReuse: (left: PinnedGitLabMr, right: PinnedGitLabMr) =>
			left.iid === right.iid &&
			left.versionId === right.versionId &&
			left.base === right.base &&
			left.head === right.head &&
			sameBinding(left, right),
		async openRevisions(pinned: PinnedGitLabMr, signal: AbortSignal, options?: { useLocalObjects: boolean }) {
			const input = await revisionInput(pinned, signal, options);
			return translateStoreFailure(() => revisionStore.openRevisions(input));
		},
		async resolveLatest(
			repositoryPath: string,
			iid: number,
			signal: AbortSignal = new AbortController().signal,
			previous?: PinnedGitLabMr,
			invalidatePrevious?: () => void,
		): Promise<PinnedGitLabMr> {
			signal.throwIfAborted();
			if (!isPositiveSafeInteger(iid)) throw new GitLabMrError("Invalid GitLab merge request IID");
			const project = await approvedProject(server, workspaceRoot, repositories, repositoryPath, git, signal);
			const priorBinding = previous && projects.get(previous);
			if (priorBinding && !bindingsMatch(priorBinding, project)) invalidatePrevious?.();
			const projectUrl = gitLabProjectApiUrl(server, project.projectPath);
			const version = await readLatest(fetch, projectUrl, iid, token, signal, metadataTimeoutMs, metadataMaxBytes);
			const pinned = Object.freeze({ repositoryPath, projectPath: project.projectPath, iid, ...version });
			projects.set(pinned, project);
			return pinned;
		},
		async revalidate(pinned: PinnedGitLabMr, signal: AbortSignal) {
			await revisionInput(pinned, signal);
		},
	};
}

function latestVersion(data: unknown) {
	const saved = parseLatestSavedVersion(data);
	if (!saved) {
		if (!Array.isArray(data) || !data[0] || typeof data[0] !== "object") {
			throw new GitLabMrError("GitLab has no saved merge request version");
		}
		throw new GitLabMrError("GitLab's latest saved merge request version is invalid");
	}
	const { id, ...refs } = saved;
	return { versionId: id, ...refs };
}

// Read the existing merge ref, never the /merge_ref endpoint that can regenerate it.
// A saved version's start SHA does not track later target-branch pushes.
async function mergeResult(get: (path: string) => Promise<unknown>, iid: number, source: string) {
	const mr = await get(`merge_requests/${iid}`);
	if (!mr || typeof mr !== "object") return;
	const { state, sha, target_branch: branch, has_conflicts: conflicts } = mr as Record<string, unknown>;
	if (state !== "opened" || sha !== source || conflicts === true || typeof branch !== "string" || !branch) return;

	const commit = (ref: string) => get(`repository/commits/${encodeURIComponent(ref)}?stats=false`);
	const [target, merge] = await Promise.all([
		commit(`refs/heads/${branch}`),
		commit(`refs/merge-requests/${iid}/merge`),
	]);
	if (!target || typeof target !== "object" || !("id" in target) || !isFullGitSha(target.id)) return;
	if (!merge || typeof merge !== "object") return;
	const { id, parent_ids: parents } = merge as Record<string, unknown>;
	if (
		!isFullGitSha(id) ||
		!Array.isArray(parents) ||
		parents.length !== 2 ||
		parents[0] !== target.id ||
		parents[1] !== source
	)
		return;
	return { base: target.id, head: id, mergeResult: true as const };
}

async function readLatest(
	fetch: typeof globalThis.fetch,
	projectUrl: string,
	iid: number,
	token: string,
	callerSignal: AbortSignal,
	timeoutMs: number,
	maxBytes: number,
) {
	const controller = new AbortController();
	const signal = AbortSignal.any([callerSignal, controller.signal]);
	const timer = setTimeout(
		() => controller.abort(new GitLabMrError("GitLab merge request version metadata timed out")),
		timeoutMs,
	);
	const get = async (path: string) => {
		const response = await gitLabRequest({
			url: `${projectUrl}/${path}`,
			method: "GET",
			token,
			signal,
			maxBytes,
			fetch,
		});
		signal.throwIfAborted();
		if (!response.ok) {
			if (response.tooLarge && response.status >= 200 && response.status < 300) {
				throw new GitLabMrError("GitLab merge request version metadata exceeded its size limit");
			}
			throw new GitLabMrError(metadataError);
		}
		if (response.status === 204) throw new GitLabMrError(metadataError);
		return response.data;
	};
	try {
		const saved = latestVersion(await get(`merge_requests/${iid}/versions?per_page=1`));
		// The optional preview shares the metadata deadline and must not prevent saved-diff review.
		const preview = await mergeResult(get, iid, saved.head).catch(() => undefined);
		callerSignal.throwIfAborted();
		return { ...saved, ...preview };
	} finally {
		clearTimeout(timer);
		controller.abort();
	}
}
