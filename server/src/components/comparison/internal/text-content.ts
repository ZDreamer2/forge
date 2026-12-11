export type DecodedTextContent =
	| { readonly kind: "text"; readonly content: string }
	| { readonly kind: "unsupported"; readonly reason: "binary" | "encoding" };

/** Reject NUL bytes and invalid UTF-8 sequences without mutating BOM or line endings. */
export function decodeTextContent(bytes: Buffer): DecodedTextContent {
	if (bytes.includes(0)) return { kind: "unsupported", reason: "binary" };
	try {
		return { kind: "text", content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) };
	} catch {
		return { kind: "unsupported", reason: "encoding" };
	}
}
