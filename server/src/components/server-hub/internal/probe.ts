import { fetchJson } from "../../../lib/json-fetch/index.ts";
import type { ServerRegistration } from "../../configuration/index.ts";
import { type ProbeDependencies, type ProbeResult, unavailable } from "./types.ts";

function workspaceRootOf(value: unknown): string | null {
	if (typeof value !== "object" || value === null) return null;
	const identity = value as Record<string, unknown>;
	const workspace = identity.workspace;
	if (typeof workspace !== "object" || workspace === null) return null;
	const record = workspace as Record<string, unknown>;
	if (
		typeof record.root !== "string" ||
		!record.root ||
		record.root.includes("\0") ||
		Buffer.byteLength(record.root, "utf8") > 4096 ||
		typeof record.name !== "string" ||
		!Array.isArray(identity.repositories)
	)
		return null;
	return record.root;
}

export async function probeWorkspace(
	registration: ServerRegistration,
	signal: AbortSignal,
	deps: ProbeDependencies,
): Promise<ProbeResult> {
	const result = await fetchJson(
		{ url: "api/workspace", base: registration.url, signal, timeoutMs: 3_000, maxBytes: 64 * 1024 },
		deps,
	);
	if (!result.ok) {
		switch (result.reason) {
			case "http_status":
				return unavailable(`Workspace probe returned HTTP ${result.status}`);
			case "media_type":
				return unavailable("Workspace probe did not return JSON");
			case "empty_body":
				return unavailable("Workspace probe returned an invalid workspace identity");
			case "too_large":
				return unavailable("Workspace probe body exceeded 64 KiB");
			case "invalid_json":
				return unavailable("Workspace probe returned malformed JSON");
			case "timeout":
				return unavailable("Workspace probe exceeded its 3-second deadline");
			case "aborted":
				return unavailable("Workspace probe was canceled");
			case "invalid_url":
			case "network":
				return unavailable("Workspace probe could not read a valid response");
		}
	}
	const workspaceRoot = workspaceRootOf(result.value);
	if (workspaceRoot === null) return unavailable("Workspace probe returned an invalid workspace identity");
	return { status: "reachable", workspaceRoot, error: null };
}
