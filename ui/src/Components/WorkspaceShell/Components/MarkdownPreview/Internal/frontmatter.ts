import { parse } from "yaml";

export type FrontmatterEntry = {
	readonly key: string;
	readonly value: string;
};

function formatYamlValue(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	if (Array.isArray(value)) return value.map((item) => formatYamlValue(item)).join(", ");
	if (value instanceof Date) return value.toISOString();
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}

/** Extract leading YAML frontmatter entries for structured display while remark-frontmatter strips them from the body. */
export function parseFrontmatter(source: string) {
	const normalized = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
	const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
	if (!match) return { entries: [], endLine: 0 };
	const raw = match[1] ?? "";
	return { entries: parseEntries(raw), endLine: raw.split("\n").length + 2 };
}

function parseEntries(raw: string): FrontmatterEntry[] {
	try {
		const parsed = parse(raw);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return Object.entries(parsed as Record<string, unknown>).map(([key, value]) => ({
				key,
				value: formatYamlValue(value),
			}));
		}
	} catch {
		// Fall back to flat key: value lines when frontmatter contains non-strict YAML.
	}
	const fallback: FrontmatterEntry[] = [];
	for (const line of raw.split("\n")) {
		const entry = /^([^:\s][^:]*):\s*(.*)$/.exec(line);
		if (entry) fallback.push({ key: (entry[1] ?? "").trim(), value: (entry[2] ?? "").trim() });
	}
	return fallback;
}

export type ResolvedMarkdownLink =
	| { readonly kind: "external"; readonly href: string }
	| { readonly kind: "workspace"; readonly path: string }
	| { readonly kind: "fragment" | "mailto"; readonly href: string }
	| { readonly kind: "unsupported" };

/** Resolve relative Markdown destinations against the current workspace-relative file path. */
export function resolveMarkdownHref(filePath: string, href: string | undefined): ResolvedMarkdownLink {
	const unsupported = { kind: "unsupported" } as const;
	if (!href) return unsupported;
	if (/^https?:\/\//i.test(href)) return URL.canParse(href) ? { kind: "external", href } : unsupported;
	if (href.startsWith("#")) return { kind: "fragment", href };
	if (/^mailto:/i.test(href)) return { kind: "mailto", href };
	if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return unsupported;
	const rawPath = href.split(/[?#]/, 1)[0];
	if (!rawPath) return unsupported;
	let decoded: string;
	try {
		decoded = decodeURIComponent(rawPath);
	} catch {
		return unsupported;
	}
	if (decoded.startsWith("//") || /[\\\0]/.test(decoded) || /(?:^|\/)\.{0,2}$/.test(decoded)) return unsupported;
	const parts = decoded.startsWith("/") ? [] : filePath.split("/").slice(0, -1);
	for (const segment of decoded.split("/")) {
		if (!segment || segment === ".") continue;
		if (segment === "..") {
			if (parts.length === 0) return unsupported;
			parts.pop();
		} else {
			parts.push(segment);
		}
	}
	return { kind: "workspace", path: parts.join("/") };
}
