import { MIMEType } from "node:util";
import type { CurrentIssueContext } from "../../current-issue/index.ts";
import type { OutgoingRepository } from "./outgoing-commits.ts";
import type { OutgoingCommits } from "./workspace-summary.ts";

export interface WorkspaceSummary {
	readonly currentIssue: CurrentIssueContext;
	readonly outgoingCommits: OutgoingCommits;
}

export type PeerResult =
	| { readonly status: "available"; readonly summary: WorkspaceSummary; readonly error: null }
	| { readonly status: "unavailable"; readonly summary: null; readonly error: string };

export interface PeerDependencies {
	readonly fetch: typeof globalThis.fetch;
	setTimeout(callback: () => void, delay: number): unknown;
	clearTimeout(handle: unknown): void;
}

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function issueText(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "" && !value.includes("\0");
}

function parseCurrentIssue(value: unknown): CurrentIssueContext | null {
	if (!record(value)) return null;
	const { status, stale, issue } = value;
	if (typeof stale !== "boolean") return null;
	if (status === "none" && issue === null) return { status, stale, issue };
	if (status === "unavailable" && issue === null && stale) return { status, stale, issue };
	if (status !== "selected" || !record(issue)) return null;
	const { id, forgeDirectory } = issue;
	if ((id !== null && !issueText(id)) || !issueText(forgeDirectory)) return null;
	return { status, stale, issue: { id, forgeDirectory } };
}

function parseRepository(value: unknown): OutgoingRepository | null {
	if (!record(value)) return null;
	const { path, status, count, base, reason } = value;
	if (typeof path !== "string" || !path || path.includes("\0")) return null;
	if (status === "available") {
		if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return null;
		if (base !== "upstream" && base !== "origin-head" && base !== "origin-master" && base !== "origin-main")
			return null;
		return { path, status, count, base };
	}
	if (status !== "unavailable") return null;
	if (reason !== "broken_upstream" && reason !== "no_base" && reason !== "unborn_head" && reason !== "unavailable")
		return null;
	return { path, status, reason };
}

function parseSummary(value: unknown): WorkspaceSummary | null {
	if (!record(value) || !record(value.outgoingCommits)) return null;
	const currentIssue = parseCurrentIssue(value.currentIssue);
	const { observedAt, repositories: entries } = value.outgoingCommits;
	if (!currentIssue || typeof observedAt !== "string" || !Array.isArray(entries)) return null;
	const parsed = Date.parse(observedAt);
	if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== observedAt) return null;
	const repositories: OutgoingRepository[] = [];
	const paths = new Set<string>();
	let max: number | null = entries.length ? null : 0;
	for (const item of entries) {
		const repo = parseRepository(item);
		if (!repo || paths.has(repo.path)) return null;
		paths.add(repo.path);
		repositories.push(repo);
		if (repo.status === "available") max = Math.max(max ?? 0, repo.count);
	}
	if (value.outgoingCommits.max !== max) return null;
	return { currentIssue, outgoingCommits: { observedAt, repositories, max } };
}

function jsonMediaType(header: string | null): boolean {
	if (!header || header.includes(",")) return false;
	try {
		const media = new MIMEType(header);
		return media.essence === "application/json" || (media.subtype.length > 5 && media.subtype.endsWith("+json"));
	} catch {
		return false;
	}
}

function failure(error: string): PeerResult {
	return { status: "unavailable", summary: null, error };
}

export async function fetchPeerSummary(url: string, signal: AbortSignal, deps: PeerDependencies): Promise<PeerResult> {
	if (signal.aborted) return failure("Peer summary fetch was canceled");
	const controller = new AbortController();
	const request = AbortSignal.any([signal, controller.signal]);
	const timeout = deps.setTimeout(() => controller.abort(), 6_000);
	let response: Response | undefined;
	let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
	try {
		response = await deps.fetch(new URL("api/workspace/summary", url), {
			method: "GET",
			headers: { Accept: "application/json" },
			redirect: "manual",
			credentials: "omit",
			signal: request,
		});
		request.throwIfAborted();
		if (!response.ok) return failure(`Peer returned HTTP ${response.status}`);
		if (!jsonMediaType(response.headers.get("content-type"))) return failure("Peer did not return JSON");
		if (!response.body) return failure("Peer returned an empty summary");
		reader = response.body.getReader();
		const decoder = new TextDecoder("utf-8", { fatal: true });
		let size = 0;
		let text = "";
		while (true) {
			const chunk = await reader.read();
			request.throwIfAborted();
			if (chunk.done) break;
			size += chunk.value.byteLength;
			if (size > 64 * 1024) return failure("Peer summary exceeded 64 KiB");
			text += decoder.decode(chunk.value, { stream: true });
		}
		const summary = parseSummary(JSON.parse(text + decoder.decode()));
		if (!summary) return failure("Peer returned an incompatible summary");
		return { status: "available", summary, error: null };
	} catch {
		if (controller.signal.aborted) return failure("Peer exceeded its 6-second deadline");
		if (signal.aborted) return failure("Peer summary fetch was canceled");
		return failure("Could not read a valid peer summary");
	} finally {
		controller.abort();
		deps.clearTimeout(timeout);
		try {
			if (reader) await reader.cancel();
			else await response?.body?.cancel();
		} catch {
			// Aborting the request may already have errored the body.
		} finally {
			reader?.releaseLock();
		}
	}
}
