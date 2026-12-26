// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { InlineMarkdown, MarkdownPreview } from "../MarkdownPreview";

vi.mock("../Internal/codeHighlight", async () =>
	(await import("../../../../../Lib/Testing/Testing")).codeHighlightBoundary(),
);

afterEach(cleanup);

it("keeps inline formatting and literal prefixes without blocks, navigation or image requests", () => {
	const prose = ["> 50", "1. Step", "- flag", "# title", "<root>", "[^1]: note", "text[^1]", "a_b_c"];
	const { container } = render(
		<>
			{prose.map((text) => (
				<span key={text}>
					<InlineMarkdown>{text}</InlineMarkdown>
				</span>
			))}
			<InlineMarkdown>
				{"**bold** *emphasis* ~~old~~ ``a`b`` [label](doc.md) ![diagram](https://example.org/img) https://example.org"}
			</InlineMarkdown>
		</>,
	);
	expect(Array.from(container.querySelectorAll("span"), (span) => span.textContent)).toEqual(prose);
	expect(container.querySelector("strong")).toHaveTextContent("bold");
	expect(container.querySelector("em")).toHaveTextContent("emphasis");
	expect(container.querySelector("del")).toHaveTextContent("old");
	expect(container.querySelector("code")).toHaveTextContent("a`b");
	expect(container).toHaveTextContent("label diagram https://example.org");
	expect(container.querySelector(":not(span, strong, em, del, code)")).toBeNull();
});

it("only annotates source blocks, frontmatter, highlighted fences and table rows when requested", () => {
	const content = [
		"---",
		"title: Demo",
		"---",
		"# Heading",
		"",
		"```ts",
		"const x = 1;",
		"```",
		"",
		"| Column |",
		"| --- |",
		"| Value |",
	].join("\r\n");
	const { container, rerender } = render(<MarkdownPreview filePath="doc.md" content={content} />);
	expect(container.querySelector("[data-md-line], [data-md-line-end]")).toBeNull();
	rerender(<MarkdownPreview filePath="doc.md" content={content} annotateLines />);
	expect(container.querySelector('section[data-md-line="1"][data-md-line-end="3"]')).toHaveTextContent("Demo");
	expect(container.querySelector('h1[data-md-line="4"]')).toHaveTextContent("Heading");
	expect(container.querySelector('pre[data-md-line="6"][data-md-line-end="8"]')).toHaveTextContent("tsconst x = 1;");
	expect(
		container.querySelector('table[data-md-line="10"][data-md-line-end="12"] tr[data-md-line="12"]'),
	).toHaveTextContent("Value");
});

it("isolates wrapped tight list labels from nested lists, preserving loose paragraphs and same-line ranges", () => {
	const content =
		"- Parent **bold**\n  continued `code`\n  1. child\n\n---\n\n- Loose\n\n  - detail\n\n---\n\n- - nested";
	const { container } = render(<MarkdownPreview filePath="doc.md" content={content} annotateLines />);
	const label = container.querySelector('li > span[data-md-line="1"][data-md-line-end="2"]');
	expect(label).toHaveTextContent(/^Parent bold continued code$/);
	expect(label?.nextElementSibling).toHaveTextContent("child");
	expect(container.querySelector('li > p[data-md-line="7"][data-md-line-end="7"]')).toHaveTextContent("Loose");
	expect(container.querySelector('li[data-md-line="13"][data-md-line-end="13"] > ul > li')).toHaveTextContent("nested");
});
