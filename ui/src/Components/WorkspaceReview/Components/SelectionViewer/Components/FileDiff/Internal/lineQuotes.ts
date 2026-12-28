import type { FileDiffMetadata } from "@pierre/diffs";
import { sideStart } from "./pierreAdapter";

// Pierre reveals by addition line. Only unchanged gaps need translation; a deletion
// inside a hunk has no corresponding addition, and is already visible.
export function collapsedBaseToAdditionLine(model: FileDiffMetadata, line: number) {
	if (model.isPartial || line < 1 || line > model.deletionLines.length) return undefined;
	let offset = 0;
	for (const hunk of model.hunks) {
		const start = sideStart(hunk.deletionStart, hunk.deletionCount);
		if (line <= start) break;
		const end = start + hunk.deletionCount;
		if (line <= end) return undefined;
		offset = sideStart(hunk.additionStart, hunk.additionCount) + hunk.additionCount - end;
	}
	const addition = line + offset;
	return addition > 0 && addition <= model.additionLines.length ? addition : undefined;
}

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
