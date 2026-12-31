import type { GitLabMrReviewComment } from "./types.ts";

const positionField = /^(?:position|line[ _]code|(?:old|new)[ _]line|line)(?:\b|\[)/i;
const otherField = /\b(?:note|body|text)\b/i;

// A note validation failure must not turn into a second attempt with different content.
function onlyPositionErrors(value: unknown, scoped = false, depth = 0): boolean {
	if (depth > 6) return false;
	if (typeof value === "string") {
		const message = value.replace(/^400 Bad request\s*[-:]?\s*/i, "");
		const rails = /^Note \{:(position|line_code|old_line|new_line)=>\[[^\]]+\]\}$/i;
		return rails.test(message) || (!!message && !otherField.test(message) && (scoped || positionField.test(message)));
	}
	if (Array.isArray(value))
		return value.length > 0 && value.every((item) => onlyPositionErrors(item, scoped, depth + 1));
	if (!value || typeof value !== "object") return false;
	const fields = Object.entries(value);
	return (
		fields.length > 0 &&
		fields.every(([key, detail]) => {
			if (["message", "error", "errors"].includes(key)) return onlyPositionErrors(detail, scoped, depth + 1);
			const positional = positionField.test(key) || key === "original_position" || key === "change_position";
			return positional && onlyPositionErrors(detail, true, depth + 1);
		})
	);
}

export function isPositionError(status: number, data: unknown) {
	return (status === 400 || status === 422) && onlyPositionErrors(data);
}

function citedName(path: string) {
	const encoded = JSON.stringify(path).replace(
		/[\u0085\u2028\u2029]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
	return encoded.slice(1, -1) === path ? path : encoded;
}

export function generalNote(overall: string | undefined, comments: readonly GitLabMrReviewComment[]) {
	const parts = overall?.trim() ? [overall] : [];
	for (const [index, comment] of comments.entries()) {
		const location =
			comment.side === "base"
				? `${citedName(comment.oldPath ?? comment.path)} (Before L${comment.line})`
				: `${citedName(comment.path)}:${comment.line}`;
		// Only user-authored Markdown, never a source line or filename, may start a quick action.
		const quote = comment.quote.replace(/[\r\n\u0085\u2028\u2029]/g, " ");
		parts.push(`${index + 1}. ${location}\n${quote.trim() ? `> ${quote}` : ">"}\n\n${comment.text}`);
	}
	return parts.join("\n\n");
}
