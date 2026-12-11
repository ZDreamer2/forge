import type { FilePatchContext } from "../../../file-diff-result.ts";
import { EntryRefusal } from "./local-text.ts";
import type { PlanEntry } from "./parse-plan.ts";

const PATCH_LIMIT = 4 * 1024 * 1024;
function quote(path: string): string {
	const bytes = Buffer.from(path);
	if (!bytes.some((value) => value < 32 || value >= 127 || value === 34 || value === 92)) return path;
	return `"${Array.from(bytes, (value) => (value === 34 ? '\\"' : value === 92 ? "\\\\" : value === 9 ? "\\t" : value === 10 ? "\\n" : value === 13 ? "\\r" : value < 32 || value >= 127 ? `\\${value.toString(8).padStart(3, "0")}` : String.fromCharCode(value))).join("")}"`;
}
const MISSING_NEWLINE = "\n\\ No newline at end of file\n";

function patchTooLarge(): never {
	throw new EntryRefusal("too_large", "Synthetic patch exceeds the acquisition limit");
}

function visibleLines(text: string, limit = Infinity) {
	let end = 0;
	let count = 0;
	while (end < text.length && count < limit) {
		const newline = text.indexOf("\n", end);
		end = newline < 0 ? text.length : newline + 1;
		count++;
		// UTF-16 length plus line prefixes is a lower bound on patch bytes.
		if (end + count > PATCH_LIMIT) patchTooLarge();
	}
	const body = text.slice(0, end);
	const terminated = body.endsWith("\n");
	return {
		body,
		count,
		terminated,
		bytes: Buffer.byteLength(body) + count + (count && !terminated ? MISSING_NEWLINE.length : 0),
	};
}

function payload(prefix: string, { body, count, terminated }: ReturnType<typeof visibleLines>): string {
	if (!count) return "";
	const lines = terminated ? body.slice(0, -1) : body;
	return prefix + lines.replaceAll("\n", `\n${prefix}`) + (terminated ? "\n" : MISSING_NEWLINE);
}
export function syntheticPair(entry: PlanEntry, baseline: string, context: FilePatchContext) {
	const baseBytes = entry.action === "CREATE" ? 0 : Buffer.byteLength(baseline);
	const currentBytes =
		entry.action === "DELETE" ? 0 : Buffer.byteLength(entry.notes) + (entry.action === "UPDATE" ? baseBytes : 0);
	if (currentBytes > 8 * 1024 * 1024)
		throw new EntryRefusal("too_large", "Synthetic text exceeds the acquisition limit");
	const deleting = entry.action === "DELETE";
	const notes = visibleLines(deleting ? "" : entry.notes);
	const visible = visibleLines(
		entry.action === "CREATE" ? "" : baseline,
		entry.action === "UPDATE" && context === 3 ? 3 : Infinity,
	);
	const statistics = {
		added: notes.count,
		removed: deleting ? visible.count : 0,
		binary: false,
	};
	const oldPath = quote(`a/${entry.path}`),
		newPath = quote(`b/${entry.path}`);
	let header = `diff --git ${oldPath} ${newPath}\n`;
	if (statistics.added || statistics.removed) {
		header += `--- ${entry.action === "CREATE" ? "/dev/null" : oldPath}\n+++ ${deleting ? "/dev/null" : newPath}\n`;
		const oldCount = visible.count;
		const newCount = deleting ? 0 : notes.count + oldCount;
		header += `@@ -${oldCount ? 1 : 0},${oldCount} +${newCount ? 1 : 0},${newCount} @@\n`;
	}
	if (Buffer.byteLength(header) + notes.bytes + visible.bytes > PATCH_LIMIT) patchTooLarge();
	return {
		patch: header + payload("+", notes) + payload(deleting ? "-" : " ", visible),
		statistics,
		baseBytes,
		currentBytes,
		markdownBytes: {
			base: entry.action === "CREATE" ? null : baseBytes,
			current: entry.action === "DELETE" ? null : currentBytes,
		},
	};
}
