import type { TextObservation } from "../Internal/pierreAdapter";

export function text(body: string, overrides: Partial<TextObservation> = {}): TextObservation {
	return {
		kind: "text",
		path: "file.ts",
		repo: ".",
		changeKind: "modified",
		context: 3,
		baseline: { kind: "commit", oid: "abc123" },
		codebases: {},
		base: { path: "file.ts", kind: "file", mode: "100644", present: true },
		current: { path: "file.ts", kind: "file", mode: "100644", present: true },
		statistics: { added: 2, removed: 2, binary: false },
		patch: `diff --git a/file.ts b/file.ts\n--- a/file.ts\n+++ b/file.ts\n${body}`,
		...overrides,
	};
}
