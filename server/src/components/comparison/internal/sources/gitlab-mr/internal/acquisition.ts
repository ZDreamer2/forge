import {
	type createRevisionStore,
	type GitProcess,
	type RevisionScope,
	RevisionStoreError,
} from "../../../../../../lib/git/index.ts";
import type { RepositoryResolution } from "../../../../../workspace-repositories/index.ts";
import { bindProject } from "./project.ts";

export class GitLabMrError extends Error {}

export interface PinnedGitLabMr {
	readonly repositoryPath: string;
	readonly projectPath: string;
	readonly iid: number;
	readonly versionId: number;
	readonly base: string;
	readonly head: string;
	readonly start?: string;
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
		} catch {
			signal.throwIfAborted();
		}
		throw new GitLabMrError("The declared repository does not have an approved GitLab origin");
	}

	return {
		async resolveLatest(
			repositoryPath: string,
			iid: number,
			signal: AbortSignal = new AbortController().signal,
		): Promise<PinnedGitLabMr> {
			signal.throwIfAborted();
			if (!positiveInteger(iid)) throw new GitLabMrError("Invalid GitLab merge request IID");
			const project = await approvedProject(repositoryPath, signal);
			const url = new URL(
				`/api/v4/projects/${encodeURIComponent(project.projectPath)}/merge_requests/${iid}/versions`,
				server,
			);
			url.searchParams.set("per_page", "1");
			const version = await readLatest(fetch, url, token, signal, metadataTimeoutMs, metadataMaxBytes);
			const pinned = Object.freeze({ repositoryPath, projectPath: project.projectPath, iid, ...version });
			projects.set(pinned, project);
			return pinned;
		},
		async withRevisions<T>(
			pinned: PinnedGitLabMr,
			use: (scope: RevisionScope) => Promise<T>,
			signal: AbortSignal = new AbortController().signal,
		): Promise<T> {
			signal.throwIfAborted();
			const binding = projects.get(pinned);
			if (!binding) throw new GitLabMrError("Unknown pinned GitLab merge request version");
			const live = await approvedProject(binding.repositoryPath, signal);
			if (binding.gitRoot !== live.gitRoot || binding.remote.url !== live.remote.url) {
				throw new GitLabMrError("The declared GitLab origin changed after version discovery");
			}
			try {
				return await revisionStore.withRevisions(
					{
						checkout: live.gitRoot,
						remote: binding.remote,
						base: pinned.base,
						head: pinned.head,
						signal,
					},
					use,
				);
			} catch (error) {
				if (error instanceof RevisionStoreError) throw new GitLabMrError(error.message);
				throw error;
			}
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

async function readLatest(
	fetch: typeof globalThis.fetch,
	url: URL,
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
	const metadata = async () => {
		signal.throwIfAborted();
		const response = await fetch(url, { signal, redirect: "error", headers: { "PRIVATE-TOKEN": token } });
		if (signal.aborted || !response.ok || response.redirected || !response.body) {
			void response.body?.cancel().catch(() => {});
			throw new GitLabMrError(metadataError);
		}
		return latestVersion(await readJson(response, signal, maxBytes));
	};
	try {
		return await Promise.race([metadata(), cancelled]);
	} catch (error) {
		callerSignal.throwIfAborted();
		if (controller.signal.aborted) throw controller.signal.reason;
		if (error instanceof GitLabMrError) throw error;
		throw new GitLabMrError(metadataError);
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", rejectOnAbort);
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
