import {
	type FileDiffOptions,
	type FileDiffRenderProps,
	type FileOptions,
	type FileRenderProps,
	getFiletypeFromFileName,
	getSharedHighlighter,
	File as PierreFile,
	FileDiff as PierreFileDiff,
	type SupportedLanguages,
	type ThemedToken,
} from "@pierre/diffs";

// The React wrapper does not expose the released renderer's asynchronous error
// callback. Keep that callback and queued render failures inside this file view.
class ContainedDiff extends PierreFileDiff {
	private readonly fail: (error: unknown) => void;
	constructor(options: FileDiffOptions<undefined, undefined>, fail: (error: unknown) => void) {
		super({ ...options, disableErrorHandling: true });
		this.fail = fail;
		this.hunksRenderer.onHighlightError = fail;
	}
	override render(input: FileDiffRenderProps<undefined>): boolean {
		try {
			return super.render(input);
		} catch (error) {
			this.fail(error);
			return false;
		}
	}
}

class ContainedFile extends PierreFile {
	private readonly fail: (error: unknown) => void;
	constructor(options: FileOptions<undefined, undefined>, fail: (error: unknown) => void) {
		super({ ...options, disableErrorHandling: true });
		this.fail = fail;
		this.fileRenderer.onHighlightError = fail;
	}
	override render(input: FileRenderProps<undefined>): boolean {
		try {
			return super.render(input);
		} catch (error) {
			this.fail(error);
			return false;
		}
	}
}

export async function prepareHighlight(name: string) {
	await getSharedHighlighter({
		themes: ["github-light"],
		langs: ["text", getFiletypeFromFileName(name)],
		preferredHighlighter: "shiki-js",
	});
}

export function createRenderer(options: FileDiffOptions<undefined, undefined>, fail: (error: unknown) => void) {
	return new ContainedDiff(options, fail);
}

export function createFileRenderer(options: FileOptions<undefined, undefined>, fail: (error: unknown) => void) {
	return new ContainedFile(options, fail);
}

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
