import { expect, it } from "vitest";
import { collapsedBaseToAdditionLine, diffPosition, diffQuote, fileLines } from "../Internal/lineQuotes";
import { hydrateObservation, parseObservation } from "../Internal/pierreAdapter";
import { text } from "./text";

it("indexes packed hunks independently without borrowing a row from a zero-count side", () => {
	const model = parseObservation(
		text("@@ -4,0 +5,2 @@\n+one\n+two\n@@ -12,1 +13,0 @@\n-old\n@@ -20,2 +21,2 @@\n \n-before\n+after\n"),
	);
	expect(diffQuote(model, "current", 6)).toBe("two");
	expect(diffQuote(model, "base", 4)).toBeUndefined();
	expect(diffQuote(model, "base", 12)).toBe("old");
	expect(diffQuote(model, "current", 13)).toBeUndefined();
	expect(diffQuote(model, "base", 20)).toBe("");
	expect(diffQuote(model, "current", 21)).toBe("");
	expect(diffQuote(model, "base", 21)).toBe("before");
	expect(diffQuote(model, "current", 22)).toBe("after");
	expect(diffQuote(model, "current", 23)).toBeUndefined();
});

it("pairs only context rows across asymmetric replacements within a packed hunk", () => {
	const model = parseObservation(text("@@ -10,5 +10,6 @@\n-a\n+A\n+B\n+C\n middle\n-d\n-e\n+D\n end\n"));
	expect(diffPosition(model, "base", 9)).toBeUndefined();
	expect(diffPosition(model, "current", 12)).toStrictEqual({ newLine: 12 });
	expect(diffPosition(model, "base", 11)).toEqual({ oldLine: 11, newLine: 13 });
	expect(diffPosition(model, "current", 13)).toEqual({ oldLine: 11, newLine: 13 });
	expect(diffPosition(model, "base", 13)).toStrictEqual({ oldLine: 13 });
	expect(diffPosition(model, "current", 14)).toStrictEqual({ newLine: 14 });
	expect(diffPosition(model, "base", 14)).toEqual({ oldLine: 14, newLine: 15 });
	expect(diffPosition(model, "current", 16)).toBeUndefined();
});

it("bounds whole-file positions to the existing side", () => {
	const added = parseObservation(text("@@ -0,0 +1 @@\n+one\n", { changeKind: "added" }));
	const deleted = parseObservation(text("@@ -1 +0,0 @@\n-one\n", { changeKind: "deleted" }));
	expect(diffPosition(added, "current", 1)).toStrictEqual({ newLine: 1 });
	expect(diffPosition(deleted, "base", 1)).toStrictEqual({ oldLine: 1 });
	expect(diffPosition(added, "base", 1)).toBeUndefined();
	expect(diffPosition(deleted, "current", 1)).toBeUndefined();
	for (const line of [0, 2]) {
		expect(diffPosition(added, "current", line)).toBeUndefined();
		expect(diffPosition(deleted, "base", line)).toBeUndefined();
	}
});

it("translates hydrated gaps across zero-count insertion and deletion boundaries", () => {
	const short = text("@@ -2,0 +3,2 @@\n+a\n+b\n@@ -5,1 +6,0 @@\n-5\n@@ -8,2 +9,2 @@\n 8\n-9\n+changed\n");
	const partial = parseObservation(short);
	expect(collapsedBaseToAdditionLine(partial, 1)).toBeUndefined();
	const model = hydrateObservation(
		short,
		partial,
		text("@@ -1,10 +1,11 @@\n 1\n 2\n+a\n+b\n 3\n 4\n-5\n 6\n 7\n 8\n-9\n+changed\n 10\n", { context: "all" }),
	);
	expect(diffPosition(partial, "base", 2)).toBeUndefined();
	expect(diffPosition(partial, "current", 6)).toBeUndefined();
	expect(diffPosition(model, "current", 3)).toStrictEqual({ newLine: 3 });
	expect(diffPosition(model, "base", 5)).toStrictEqual({ oldLine: 5 });
	for (const [oldLine, newLine] of [
		[2, 2],
		[3, 5],
		[4, 6],
		[6, 7],
		[10, 11],
	] as const) {
		expect(collapsedBaseToAdditionLine(model, oldLine)).toBe(newLine);
		expect(diffPosition(model, "base", oldLine)).toEqual({ oldLine, newLine });
		expect(diffPosition(model, "current", newLine)).toEqual({ oldLine, newLine });
	}
	for (const line of [0, 5, 8, 9, 11]) expect(collapsedBaseToAdditionLine(model, line)).toBeUndefined();
});

it("preserves source whitespace across full diff and raw View with mixed endings and repaired EOF", () => {
	const contents = "  first \r\n\nlast";
	const model = parseObservation(
		text("@@ -0,0 +1,3 @@\n+  first \r\n+\n+last\n\\ No newline at end of file\n", { changeKind: "added" }),
	);
	expect(fileLines(contents)).toEqual(["  first ", "", "last"]);
	expect([1, 2, 3].map((line) => diffQuote(model, "current", line))).toEqual(fileLines(contents));
	expect(diffQuote(model, "current", 4)).toBeUndefined();
	const mixed = parseObservation(text("@@ -1 +1 @@\n-old\r\n\\ No newline at end of file\n+a\rb\n"));
	expect(diffQuote(mixed, "base", 1)).toBe("old");
	expect(diffQuote(mixed, "current", 1)).toBe("a\rb");
	expect(fileLines("a\rb\n")).toEqual(["a", "b", ""]);
});
