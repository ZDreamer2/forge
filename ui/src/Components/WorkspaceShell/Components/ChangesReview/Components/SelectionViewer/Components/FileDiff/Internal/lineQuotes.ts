import type { FileDiffMetadata } from "@pierre/diffs";
import type { ReviewDiffPosition } from "../../../../../../../Lib/ReviewDraftData/ReviewDraftData";
import { sideStart } from "./pierreAdapter";

// A line belongs either to a hunk or to a gap whose unchanged rows are only known after hydration.
function locateLine(model: FileDiffMetadata, side: "base" | "current", line: number) {
	const base = side === "base";
	if (line < 1 || (!model.isPartial && line > (base ? model.deletionLines : model.additionLines).length)) return;
	let offset = 0;
	for (const hunk of model.hunks) {
		const oldStart = sideStart(hunk.deletionStart, hunk.deletionCount);
		const newStart = sideStart(hunk.additionStart, hunk.additionCount);
		if (line <= (base ? oldStart : newStart)) break;
		const oldEnd = oldStart + hunk.deletionCount;
		const newEnd = newStart + hunk.additionCount;
		if (line <= (base ? oldEnd : newEnd)) return { hunk, oldStart, newStart };
		offset = newEnd - oldEnd;
	}
	if (model.isPartial) return;
	const oldLine = base ? line : line - offset;
	const newLine = base ? line + offset : line;
	if (oldLine > 0 && oldLine <= model.deletionLines.length && newLine > 0 && newLine <= model.additionLines.length)
		return { gap: { oldLine, newLine } };
}

// Pierre reveals by addition line. Rows in hunks are already visible.
export function collapsedBaseToAdditionLine(model: FileDiffMetadata, line: number) {
	return locateLine(model, "base", line)?.gap?.newLine;
}

export function diffPosition(
	model: FileDiffMetadata,
	side: "base" | "current",
	line: number,
): ReviewDiffPosition | undefined {
	const location = locateLine(model, side, line);
	if (!location?.hunk) return location?.gap;
	let oldLine = location.oldStart;
	let newLine = location.newStart;
	for (const block of location.hunk.hunkContent) {
		if (block.type === "context") {
			const distance = line - (side === "base" ? oldLine : newLine);
			if (distance <= block.lines) return { oldLine: oldLine + distance, newLine: newLine + distance };
			oldLine += block.lines;
			newLine += block.lines;
		} else {
			oldLine += block.deletions;
			newLine += block.additions;
			if (side === "base" && line <= oldLine) return { oldLine: line };
			if (side === "current" && line <= newLine) return { newLine: line };
		}
	}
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
