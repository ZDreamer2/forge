import { expect, it } from "vitest";
import { collapsedBaseToAdditionLine, diffQuote, fileLines } from "../Internal/lineQuotes";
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

it("translates only complete Before gaps across zero-count insertion and deletion boundaries", () => {
	const short = text("@@ -2,0 +3,2 @@\n+a\n+b\n@@ -5,1 +6,0 @@\n-5\n@@ -8,2 +9,2 @@\n 8\n-9\n+changed\n");
	const partial = parseObservation(short);
	expect(collapsedBaseToAdditionLine(partial, 1)).toBeUndefined();
	const model = hydrateObservation(
		short,
		partial,
		text("@@ -1,10 +1,11 @@\n 1\n 2\n+a\n+b\n 3\n 4\n-5\n 6\n 7\n 8\n-9\n+changed\n 10\n", { context: "all" }),
	);
	expect(collapsedBaseToAdditionLine(model, 2)).toBe(2);
	expect(collapsedBaseToAdditionLine(model, 3)).toBe(5);
	expect(collapsedBaseToAdditionLine(model, 4)).toBe(6);
	expect(collapsedBaseToAdditionLine(model, 6)).toBe(7);
	expect(collapsedBaseToAdditionLine(model, 10)).toBe(11);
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
