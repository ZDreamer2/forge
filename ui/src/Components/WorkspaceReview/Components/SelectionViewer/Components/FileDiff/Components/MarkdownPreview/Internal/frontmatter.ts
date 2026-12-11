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
export function parseFrontmatterEntries(source: string): FrontmatterEntry[] {
	const normalized = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
	const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
	if (!match) return [];
	const raw = match[1] ?? "";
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
	| { readonly kind: "fragment"; readonly href: string }
	| { readonly kind: "other"; readonly href: string };

/** Resolve relative Markdown destinations against the current workspace-relative file path. */
export function resolveMarkdownHref(filePath: string, href: string | undefined): ResolvedMarkdownLink | undefined {
	if (!href) return undefined;
	if (/^https?:\/\//i.test(href)) return { kind: "external", href };
	if (href.startsWith("#")) return { kind: "fragment", href };
	if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return { kind: "other", href };
	const rawPath = href.split(/[?#]/, 1)[0] ?? "";
	if (!rawPath) return { kind: "fragment", href };
	let decoded = rawPath;
	try {
		decoded = decodeURIComponent(rawPath);
	} catch {
		// Keep literal path if percent-encoding is malformed.
	}
	const parts = decoded.startsWith("/") ? [] : filePath.split("/").slice(0, -1);
	for (const segment of decoded.split("/")) {
		if (!segment || segment === ".") continue;
		if (segment === "..") {
			if (parts.length === 0) return { kind: "other", href };
			parts.pop();
		} else {
			parts.push(segment);
		}
	}
	return parts.length > 0 ? { kind: "workspace", path: parts.join("/") } : { kind: "other", href };
}
