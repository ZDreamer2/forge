import { type createRevisionStore, type GitProcess, RevisionStoreError } from "../../../../../../lib/git/index.ts";
import type { RepositoryResolution } from "../../../../../workspace-repositories/index.ts";
import { GitLabMrError } from "../../../source-errors.ts";
import { bindProject, resolveProjectLink, unavailableRepository } from "./project.ts";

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

const fullOid = /^[0-9a-f]{40}$/;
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
	const server = new URL(origin);
	if (server.protocol !== "https:" || (origin !== server.origin && origin !== `${server.origin}/`)) {
		throw new TypeError("GitLab metadata needs an HTTPS origin");
	}
	if (
		!Number.isSafeInteger(metadataMaxBytes) ||
		metadataMaxBytes < 1 ||
		!Number.isSafeInteger(metadataTimeoutMs) ||
		metadataTimeoutMs < 1 ||
		metadataTimeoutMs > 2_147_483_647
	) {
		throw new TypeError("Invalid GitLab metadata bounds");
	}
	type ProjectBinding = NonNullable<Awaited<ReturnType<typeof bindProject>>>;
	const projects = new WeakMap<PinnedGitLabMr, ProjectBinding>();

	async function approvedProject(path: string, signal: AbortSignal) {
		try {
			const project = await bindProject(server, workspaceRoot, repositories, path, git, signal);
			if (project) return project;
		} catch (error) {
			signal.throwIfAborted();
			if (!unavailableRepository(error)) throw new GitLabMrError("The declared GitLab origin could not be checked");
		}
		throw new GitLabMrError("The declared repository does not have an approved GitLab origin", true);
	}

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
		const live = await approvedProject(binding.repositoryPath, signal);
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
			if (!positiveInteger(iid)) throw new GitLabMrError("Invalid GitLab merge request IID");
			const project = await approvedProject(repositoryPath, signal);
			const priorBinding = previous && projects.get(previous);
			if (priorBinding && !bindingsMatch(priorBinding, project)) invalidatePrevious?.();
			const projectUrl = new URL(`/api/v4/projects/${encodeURIComponent(project.projectPath)}/`, server);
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

function positiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function oid(value: unknown): value is string {
	return typeof value === "string" && fullOid.test(value);
}

function latestVersion(data: unknown) {
	const first: unknown = Array.isArray(data) ? data[0] : undefined;
	if (!first || typeof first !== "object") throw new GitLabMrError("GitLab has no saved merge request version");
	const {
		id,
		base_commit_sha: base,
		head_commit_sha: head,
		start_commit_sha: start,
	} = first as Record<string, unknown>;
	if (!positiveInteger(id) || !oid(base) || !oid(head) || (start != null && !oid(start))) {
		throw new GitLabMrError("GitLab's latest saved merge request version is invalid");
	}
	return { versionId: id, base, head, ...(start ? { start } : {}) };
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
	if (!target || typeof target !== "object" || !("id" in target) || !oid(target.id)) return;
	if (!merge || typeof merge !== "object") return;
	const { id, parent_ids: parents } = merge as Record<string, unknown>;
	if (!oid(id) || !Array.isArray(parents) || parents.length !== 2 || parents[0] !== target.id || parents[1] !== source)
		return;
	return { base: target.id, head: id, mergeResult: true as const };
}

async function readLatest(
	fetch: typeof globalThis.fetch,
	projectUrl: URL,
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
	let rejectOnAbort: () => void = () => {};
	const cancelled = new Promise<never>((_, reject) => {
		rejectOnAbort = () => reject(signal.reason);
		if (signal.aborted) rejectOnAbort();
		else signal.addEventListener("abort", rejectOnAbort, { once: true });
	});
	const get = async (path: string) => {
		signal.throwIfAborted();
		const response = await fetch(new URL(path, projectUrl), {
			signal,
			redirect: "error",
			headers: { "PRIVATE-TOKEN": token },
		});
		if (signal.aborted || !response.ok || response.redirected || !response.body) {
			void response.body?.cancel().catch(() => {});
			throw new GitLabMrError(metadataError);
		}
		return readJson(response, signal, maxBytes);
	};
	try {
		const saved = latestVersion(await Promise.race([get(`merge_requests/${iid}/versions?per_page=1`), cancelled]));
		// The optional preview shares the metadata deadline and must not prevent saved-diff review.
		const preview = await Promise.race([mergeResult(get, iid, saved.head), cancelled]).catch(() => undefined);
		callerSignal.throwIfAborted();
		return { ...saved, ...preview };
	} catch (error) {
		callerSignal.throwIfAborted();
		if (controller.signal.aborted) throw controller.signal.reason;
		if (error instanceof GitLabMrError) throw error;
		throw new GitLabMrError(metadataError);
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", rejectOnAbort);
		controller.abort();
	}
}

async function readJson(response: Response, signal: AbortSignal, maxBytes: number): Promise<unknown> {
	if (!response.body) throw new GitLabMrError(metadataError);
	const reader = response.body.getReader();
	const cancel = () => {
		void reader.cancel().catch(() => {});
	};
	signal.addEventListener("abort", cancel, { once: true });
	try {
		const declared = response.headers.get("content-length");
		if (declared && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
			throw new GitLabMrError("GitLab merge request version metadata exceeded its size limit");
		}
		const chunks: Uint8Array[] = [];
		let size = 0;
		for (;;) {
			signal.throwIfAborted();
			const { done, value } = await reader.read();
			signal.throwIfAborted();
			if (done) break;
			size += value.byteLength;
			if (size > maxBytes) throw new GitLabMrError("GitLab merge request version metadata exceeded its size limit");
			chunks.push(value);
		}
		return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
	} finally {
		signal.removeEventListener("abort", cancel);
		cancel();
		reader.releaseLock();
	}
}
