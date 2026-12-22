import { expect, it } from "vitest";
import { resolveMarkdownHref } from "../Internal/frontmatter";

it.each([
	"",
	"?view=issue",
	"file:///etc",
	"ftp://example.com",
	"//example.com",
	"%2F%2Fhost",
	".",
	"/",
	"./",
	"../../ChunkPlan.md",
	"%2e%2e/../ChunkPlan.md",
	"https://[",
	"bad%path",
])("rejects unsupported Markdown link %j", (href) => {
	expect(resolveMarkdownHref("docs/file.md", href)).toEqual({ kind: "unsupported" });
});

it.each(["../plans/My%20Issue/ChunkPlan.md#notes", "/plans/My%20Issue/ChunkPlan.md"])(
	"normalizes Markdown link %j against its file",
	(href) => {
		expect(resolveMarkdownHref("docs/file.md", href)).toEqual({
			kind: "workspace",
			path: "plans/My Issue/ChunkPlan.md",
		});
	},
);

it.each([
	["#details", "fragment"],
	["mailto:dev@example.com", "mailto"],
	["https://example.com", "external"],
	["http://example.com", "external"],
])("preserves Markdown destination %j", (href, kind) => {
	expect(resolveMarkdownHref("docs/file.md", href)).toEqual({ kind, href });
});
