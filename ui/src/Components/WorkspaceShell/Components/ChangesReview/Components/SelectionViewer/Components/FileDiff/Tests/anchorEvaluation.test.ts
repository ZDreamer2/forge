import type { GitLabMrIdentity, WorkspaceFileContent } from "@forge/api-contract";
import { expect, it } from "vitest";
import { workingChanges } from "../../../../../../../Internal/comparisonSelection";
import type { ReviewAnchor } from "../../../../../../../Lib/ReviewDraftData/ReviewDraftData";
import { anchorEvaluation, type FileObservation } from "../Internal/anchorEvaluation";
import { hydrateObservation, parseObservation } from "../Internal/pierreAdapter";
import { text } from "./text";

const short = text("@@ -2 +2 @@\n-old\n+new\n");
const current: ReviewAnchor = {
	comparison: workingChanges,
	path: short.path,
	side: "current",
	line: 2,
	quote: "new",
	mode: "split",
};
const before: ReviewAnchor = { ...current, side: "base", quote: "old" };
const view: WorkspaceFileContent = { ...short, side: "current", content: "first\r\nnew" };

it("distinguishes omitted context from a disproven quote and a line outside the hydrated file", () => {
	const partial = parseObservation(short);
	const { evaluate } = anchorEvaluation(workingChanges, short.path, short, partial);
	expect(evaluate(current)).toBe("match");
	expect(evaluate(before)).toBe("match");
	expect(evaluate({ ...current, quote: "old" })).toBe("stale");
	const omitted = { ...before, line: 1, quote: "first" };
	expect(evaluate(omitted)).toBe("unobserved");
	expect(evaluate({ ...current, line: 3 })).toBe("unobserved");
	const complete = text("@@ -1,2 +1,2 @@\n first\n-old\n+new\n", { context: "all" });
	const full = anchorEvaluation(workingChanges, short.path, short, hydrateObservation(short, partial, complete));
	expect(full.evaluate(omitted)).toBe("match");
	expect(full.evaluate({ ...current, line: 3 })).toBe("stale");
});

it("checks only the side actually observed in raw or rendered View, independently of authoring mode", () => {
	const { evaluate } = anchorEvaluation(workingChanges, short.path, view);
	expect(evaluate(before)).toBe("unobserved");
	expect(evaluate(current)).toBe("match");
	expect(evaluate({ ...current, line: 3 })).toBe("stale");
	expect(evaluate({ ...current, quote: "new " })).toBe("stale");
});

it("does not mistake View-only line boundaries for source changes", () => {
	const added = text("@@ -0,0 +1 @@\n+hello\n", { changeKind: "added" });
	const diff = anchorEvaluation(workingChanges, short.path, added, parseObservation(added));
	const eof: ReviewAnchor = { ...current, mode: "view", quote: "" };
	expect(diff.evaluate(eof)).toBe("unobserved");
	expect(diff.evaluate({ ...eof, line: 3 })).toBe("stale");
	expect(diff.evaluate({ ...eof, quote: "deleted" })).toBe("stale");
	const mixed = text("@@ -1 +1 @@\n-old\n+a\rb\n");
	const patch = anchorEvaluation(workingChanges, short.path, mixed, parseObservation(mixed));
	const raw = anchorEvaluation(workingChanges, short.path, { ...view, content: "a\rb\n" });
	expect(patch.evaluate({ ...eof, line: 1, quote: "a" })).toBe("unobserved");
	expect(raw.evaluate({ ...current, line: 1, quote: "a\rb" })).toBe("unobserved");
});

it("checks the original Before path even when a changed rename still has identical text", () => {
	const renamed = { ...short, base: { ...short.base, path: "was.ts" } };
	const { evaluate, anchor } = anchorEvaluation(workingChanges, short.path, renamed, parseObservation(renamed));
	expect(evaluate(current)).toBe("match");
	expect(evaluate(before)).toBe("stale");
	expect(evaluate({ ...before, basePath: "was.ts" })).toBe("match");
	expect(evaluate({ ...before, basePath: "other.ts" })).toBe("stale");
	expect(anchor("base", 2, "unified")).toMatchObject({ basePath: "was.ts", quote: "old", mode: "unified" });
});

it("scopes pin changes and disappearance to the observed comparison and path", () => {
	const pin: GitLabMrIdentity = { kind: "gitlab-mr", repository: ".", iid: 42, versionId: 7, base: "a", head: "b" };
	const historical = { ...current, comparison: pin, pin };
	const { evaluate } = anchorEvaluation(pin, short.path, { ...view, comparison: pin });
	expect(evaluate(current)).toBe("unobserved");
	expect(evaluate(historical)).toBe("match");
	expect(evaluate({ ...historical, pin: { ...pin, versionId: 6 } })).toBe("stale");
	const gone = anchorEvaluation(workingChanges, short.path, { kind: "not_changed", codebases: {} });
	expect(gone.evaluate(current)).toBe("stale");
	expect(gone.evaluate(historical)).toBe("unobserved");
	expect(gone.evaluate({ ...current, path: "elsewhere.ts" })).toBe("unobserved");
});

it("does not infer a stale quote from metadata or a View size/encoding limit", () => {
	const check = (observation: FileObservation) =>
		anchorEvaluation(workingChanges, short.path, observation).evaluate(current);
	expect(check({ ...short, kind: "metadata_only" })).toBe("unobserved");
	expect(check({ ...view, kind: "unsupported", reason: "too_large" })).toBe("unobserved");
	expect(check({ ...view, kind: "unsupported", reason: "encoding" })).toBe("unobserved");
	expect(check({ ...view, kind: "unsupported", reason: "binary" })).toBe("stale");
});
