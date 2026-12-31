import type { MarkdownBytes } from "@forge/api-contract";

export type FormattedMarkdownSize = {
	readonly leadingText: string;
	readonly delta?: string;
	readonly description: string;
};

function formatKiB(bytes: number): string {
	return (bytes / 1024).toFixed(1);
}

/** Format server-owned Markdown UTF-8 byte sizes in KiB to one decimal place. */
export function formatMarkdownSize(markdownBytes: MarkdownBytes | null | undefined): FormattedMarkdownSize | undefined {
	if (markdownBytes === undefined) return undefined;
	if (markdownBytes === null) {
		return { leadingText: "—", description: "Markdown size unavailable" };
	}
	const { base, current } = markdownBytes;
	if (base === null && current !== null) {
		const formatted = formatKiB(current);
		return { leadingText: formatted, description: `Markdown size: ${formatted} KiB (added)` };
	}
	if (base !== null && current === null) {
		const formatted = formatKiB(base);
		return { leadingText: formatted, description: `Markdown size: ${formatted} KiB (deleted)` };
	}
	if (base === null || current === null) {
		return { leadingText: "—", description: "Markdown size unavailable" };
	}
	const baseFormatted = formatKiB(base);
	const deltaBytes = current - base;
	const deltaFormatted = formatKiB(Math.abs(deltaBytes));
	if (deltaBytes === 0 || deltaFormatted === "0.0") {
		const note = deltaBytes === 0 ? "unchanged" : "minor change";
		return { leadingText: baseFormatted, description: `Markdown size: ${baseFormatted} KiB (${note})` };
	}
	const sign = deltaBytes > 0 ? "+" : "−";
	const spokenSign = deltaBytes > 0 ? "+" : "-";
	return {
		leadingText: `${baseFormatted}${sign}`,
		delta: deltaFormatted,
		description: `Markdown size: ${baseFormatted} KiB, ${spokenSign}${deltaFormatted} KiB`,
	};
}
