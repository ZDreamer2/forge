import { expect, it } from "vitest";
import { diffQuote, fileLines } from "../Internal/lineQuotes";
import { parseObservation } from "../Internal/pierreAdapter";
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
