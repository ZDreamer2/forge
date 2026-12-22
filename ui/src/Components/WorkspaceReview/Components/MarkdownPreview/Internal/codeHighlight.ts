import {
	getFiletypeFromFileName,
	getSharedHighlighter,
	type SupportedLanguages,
	type ThemedToken,
} from "@pierre/diffs";

/** Highlight a Markdown fenced code block with the shared Shiki light theme without HTML injection. */
export async function highlightCodeTokens(code: string, language?: string): Promise<ThemedToken[][] | null> {
	const raw = language?.trim().toLowerCase();
	if (!raw) return null;
	// Map common fence aliases through Pierre's filename extension resolver when needed.
	const mapped = getFiletypeFromFileName(`file.${raw}`);
	const candidates: SupportedLanguages[] = [raw as SupportedLanguages, ...(mapped !== "text" ? [mapped] : [])];
	for (const candidate of candidates) {
		try {
			const highlighter = await getSharedHighlighter({
				themes: ["github-light"],
				langs: ["text", candidate],
				preferredHighlighter: "shiki-js",
			});
			if (!highlighter.hasLoadedLanguages([candidate])) continue;
			const result = highlighter.codeToTokens(code, {
				lang: candidate,
				theme: "github-light",
				tokenizeMaxLineLength: 1000,
			});
			return result.tokens;
		} catch {
			// Unknown or unsupported fence language falls back cleanly to plain monospace code.
		}
	}
	return null;
}
