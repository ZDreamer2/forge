import type { FileDiffMetadata } from "@pierre/diffs";

export function diffQuote(model: FileDiffMetadata, side: "base" | "current", line: number) {
	const prefix = side === "base" ? "deletion" : "addition";
	let index = line - 1;
	if (model.isPartial) {
		// Partial arrays concatenate hunks. A zero-count start names the preceding line, not a quoted row.
		const hunk = model.hunks.find((h) => {
			const offset = line - h[`${prefix}Start`];
			return offset >= 0 && offset < h[`${prefix}Count`];
		});
		if (!hunk) return undefined;
		index = hunk[`${prefix}LineIndex`] + line - hunk[`${prefix}Start`];
	}
	return model[`${prefix}Lines`][index]?.replace(/(?:\r\n|[\r\n])$/, "");
}

// Pierre File splits lone CR too, and displays the empty row after a final newline.
export function fileLines(contents: string) {
	return contents.split(/\r\n|[\n\r]/);
}
