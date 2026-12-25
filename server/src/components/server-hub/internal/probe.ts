import { fetchJson } from "../../../lib/json-fetch/index.ts";
import type { ServerRegistration } from "../../configuration/index.ts";
import { type ProbeDependencies, type ProbeResult, unavailable } from "./types.ts";

function isWorkspaceIdentity(value: unknown): boolean {
	if (typeof value !== "object" || value === null) return false;
	const identity = value as Record<string, unknown>;
	const workspace = identity.workspace;
	return (
		typeof workspace === "object" &&
		workspace !== null &&
		typeof (workspace as Record<string, unknown>).root === "string" &&
		typeof (workspace as Record<string, unknown>).name === "string" &&
		Array.isArray(identity.repositories)
	);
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
	if (!isWorkspaceIdentity(result.value)) return unavailable("Workspace probe returned an invalid workspace identity");
	return { status: "reachable", error: null };
}
