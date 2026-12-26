import { fetchJson } from "../../../lib/json-fetch/index.ts";
import type { ObservedServer, ProbeDependencies } from "./types.ts";

export type SelectionFetchResult =
	| { readonly servers: readonly ObservedServer[]; readonly error: null }
	| { readonly servers: null; readonly error: string };

function record(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function timestamp(value: unknown): value is string | null {
	if (value === null) return true;
	if (typeof value !== "string") return false;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function baseUrl(value: unknown): value is string {
	if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 2048 || !/^https?:\/\//i.test(value))
		return false;
	try {
		const url = new URL(value);
		if (
			!url.hostname ||
			url.username ||
			url.password ||
			/^https?:\/\/[^/]*@/i.test(value) ||
			/[\\?#]/u.test(value) ||
			Array.from(value).some((character) => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127)
		)
			return false;
		url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
		return url.href === value;
	} catch {
		return false;
	}
}

function parseServers(value: unknown): readonly ObservedServer[] | null {
	const payload = record(value);
	if (!payload || !Array.isArray(payload.servers) || payload.servers.length > 64) return null;
	const ids = new Set<string>();
	const servers: ObservedServer[] = [];
	for (const item of payload.servers) {
		const entry = record(item);
		if (
			!entry ||
			typeof entry.id !== "string" ||
			!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entry.id) ||
			Buffer.byteLength(entry.id, "utf8") > 128 ||
			ids.has(entry.id) ||
			typeof entry.name !== "string" ||
			!entry.name.trim() ||
			Buffer.byteLength(entry.name, "utf8") > 256 ||
			!baseUrl(entry.url)
		)
			return null;
		ids.add(entry.id);
		const observation = record(entry.availability);
		if (
			!observation ||
			!timestamp(observation.checkedAt) ||
			!timestamp(observation.lastReachableAt) ||
			typeof observation.stale !== "boolean" ||
			!(observation.error === null || (typeof observation.error === "string" && observation.error.length <= 320))
		)
			return null;
		const { status, checkedAt, lastReachableAt, error, stale } = observation;
		if (status === "unknown") {
			if (checkedAt !== null || lastReachableAt !== null || error !== null || !stale) return null;
		} else if (status === "reachable") {
			if (checkedAt === null || lastReachableAt !== checkedAt || error !== null) return null;
		} else if (status === "unavailable") {
			if (
				checkedAt === null ||
				typeof error !== "string" ||
				!error ||
				(lastReachableAt !== null && Date.parse(lastReachableAt) > Date.parse(checkedAt))
			)
				return null;
		} else return null;
		let workspaceRoot: string | null = null;
		if (entry.workspaceRoot !== undefined && entry.workspaceRoot !== null) {
			if (
				typeof entry.workspaceRoot !== "string" ||
				!entry.workspaceRoot ||
				entry.workspaceRoot.includes("\0") ||
				Buffer.byteLength(entry.workspaceRoot, "utf8") > 4096
			)
				return null;
			workspaceRoot = entry.workspaceRoot;
		}
		servers.push(
			Object.freeze({
				id: entry.id,
				name: entry.name,
				url: entry.url,
				workspaceRoot,
				availability: Object.freeze({ status, checkedAt, lastReachableAt, error, stale }),
			}),
		);
	}
	return Object.freeze(servers);
}

export async function fetchSelection(
	url: string,
	signal: AbortSignal,
	deps: ProbeDependencies,
): Promise<SelectionFetchResult> {
	const result = await fetchJson(
		{ url: "api/server-hub/servers", base: url, signal, timeoutMs: 3_000, maxBytes: 1024 * 1024 },
		deps,
	);
	const failure = (error: string): SelectionFetchResult => ({ servers: null, error });
	if (!result.ok) {
		switch (result.reason) {
			case "http_status":
				return failure(`Selected hub returned HTTP ${result.status}`);
			case "media_type":
				return failure("Selected hub did not return JSON");
			case "empty_body":
				return failure("Selected hub returned an incompatible server list");
			case "too_large":
				return failure("Selected hub body exceeded 1 MiB");
			case "invalid_json":
				return failure("Selected hub returned malformed JSON");
			case "timeout":
				return failure("Selected hub exceeded its 3-second deadline");
			case "aborted":
				return failure("Selected hub fetch was canceled");
			case "invalid_url":
			case "network":
				return failure("Selected hub could not read a valid response");
		}
	}
	const servers = parseServers(result.value);
	if (servers === null) return failure("Selected hub returned an incompatible server list");
	return { servers, error: null };
}
