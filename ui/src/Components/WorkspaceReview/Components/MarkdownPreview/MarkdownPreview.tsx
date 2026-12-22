import type { ThemedToken } from "@pierre/diffs";
import {
	Children,
	cloneElement,
	isValidElement,
	type ReactElement,
	type ReactNode,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import { highlightCodeTokens } from "./Internal/codeHighlight";
import { parseFrontmatterEntries, resolveMarkdownHref } from "./Internal/frontmatter";
import styles from "./MarkdownPreview.module.css";

const remarkPlugins = [remarkGfm, remarkFrontmatter];

const alertKinds = {
	NOTE: { label: "NOTE", className: styles.alertNote },
	TIP: { label: "TIP", className: styles.alertTip },
	IMPORTANT: { label: "IMPORTANT", className: styles.alertImportant },
	WARNING: { label: "WARNING", className: styles.alertWarning },
	CAUTION: { label: "CAUTION", className: styles.alertCaution },
} as const;

type AlertKey = keyof typeof alertKinds;

function extractAlert(children: ReactNode): { kind: AlertKey; content: ReactNode } | undefined {
	const items = Children.toArray(children);
	const firstIndex = items.findIndex((child) => !(typeof child === "string" && !child.trim()));
	if (firstIndex < 0) return undefined;
	const first = items[firstIndex];
	if (!isValidElement<{ children?: ReactNode }>(first) || first.type !== "p") return undefined;
	const paragraphItems = Children.toArray(first.props.children);
	const lead = paragraphItems[0];
	if (typeof lead !== "string") return undefined;
	const match = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\r?\n|$)/i.exec(lead);
	if (!match) return undefined;
	const kind = (match[1] ?? "NOTE").toUpperCase() as AlertKey;
	const remainder = lead.slice(match[0].length);
	const restOfParagraph = [remainder, ...paragraphItems.slice(1)].filter(
		(part) => !(typeof part === "string" && part === ""),
	);
	const nextItems = [...items];
	if (restOfParagraph.length > 0) {
		nextItems[firstIndex] = cloneElement(first, undefined, ...restOfParagraph);
	} else {
		nextItems.splice(firstIndex, 1);
	}
	return { kind, content: nextItems };
}

function tokenStyle(token: ThemedToken) {
	const style: { color?: string; fontStyle?: string; fontWeight?: number; textDecoration?: string } = {};
	if (token.color) style.color = token.color;
	if (token.fontStyle) {
		if (token.fontStyle & 1) style.fontStyle = "italic";
		if (token.fontStyle & 2) style.fontWeight = 600;
		if (token.fontStyle & 4) style.textDecoration = "underline";
	}
	return style;
}

function FencedCodeBlock({ code, language }: { code: string; language?: string | undefined }) {
	const [tokens, setTokens] = useState<ThemedToken[][] | null>(null);
	useEffect(() => {
		let active = true;
		setTokens(null);
		if (!language) return undefined;
		void highlightCodeTokens(code, language).then((result) => {
			if (active && result) setTokens(result);
		});
		return () => {
			active = false;
		};
	}, [code, language]);

	return (
		<pre>
			{language && <div className={styles.codeLang}>{language}</div>}
			<code>
				{tokens
					? tokens.map((line, lineIndex) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: Highlighted lines are static read-only token rows.
							<span key={lineIndex}>
								{line.map((token, tokenIndex) => (
									// biome-ignore lint/suspicious/noArrayIndexKey: Static Shiki tokens in one read-only line.
									<span key={tokenIndex} style={tokenStyle(token)}>
										{token.content}
									</span>
								))}
								{lineIndex < tokens.length - 1 ? "\n" : null}
							</span>
						))
					: code}
			</code>
		</pre>
	);
}

function extractCodeElement(children: ReactNode): { code: string; language?: string } | undefined {
	const items = Children.toArray(children);
	if (items.length !== 1) return undefined;
	const only = items[0];
	if (!isValidElement<{ className?: string; children?: ReactNode }>(only)) return undefined;
	const raw = only.props.children;
	const text =
		typeof raw === "string"
			? raw
			: Array.isArray(raw) && raw.every((item) => typeof item === "string")
				? raw.join("")
				: undefined;
	if (text === undefined) return undefined;
	const match = /language-([^\s]+)/.exec(only.props.className ?? "");
	return {
		code: text.replace(/\n$/, ""),
		...(match?.[1] ? { language: match[1] } : {}),
	};
}

export function MarkdownPreview({
	content,
	filePath,
	onWorkspaceLink,
	resolveWorkspaceHref,
	onUnsupportedLink,
}: {
	content: string;
	filePath: string;
	resolveWorkspaceHref?: (path: string) => string | undefined;
	onUnsupportedLink?: (href: string) => void;
	onWorkspaceLink?: ((path: string) => void) | undefined;
}) {
	// memo-reason: parsing YAML frontmatter is derived from the full document text
	// and must not rerun on unrelated viewer state updates.
	const frontmatter = useMemo(() => parseFrontmatterEntries(content), [content]);

	const links = { onWorkspaceLink, resolveWorkspaceHref, onUnsupportedLink };
	const linksRef = useRef(links);
	linksRef.current = links;

	// memo-reason: stable react-markdown component map prevents unnecessary remounts
	// of highlighted code blocks when parent viewer state updates.
	const components = useMemo<Components>(
		() => ({
			a({ href, children, title, node: _node, ...attributes }) {
				const resolved = resolveMarkdownHref(filePath, href);
				if (resolved.kind === "external") {
					return (
						<a title={title} href={resolved.href} target="_blank" rel="noopener noreferrer">
							{children}
						</a>
					);
				}
				if (resolved.kind === "fragment" || resolved.kind === "mailto") {
					return (
						<a {...attributes} title={title} href={resolved.href}>
							{children}
						</a>
					);
				}
				const { resolveWorkspaceHref, onUnsupportedLink } = linksRef.current;
				if (resolved.kind === "workspace") {
					const target = resolveWorkspaceHref
						? resolveWorkspaceHref(resolved.path)
						: `#${encodeURIComponent(resolved.path)}`;
					if (target)
						return (
							<a
								title={title}
								href={target}
								onClick={(event) => {
									if (
										resolveWorkspaceHref &&
										(event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
									)
										return;
									event.preventDefault();
									linksRef.current.onWorkspaceLink?.(resolved.path);
								}}
							>
								{children}
							</a>
						);
				}
				return onUnsupportedLink ? (
					<button
						type="button"
						className={styles.inlineLink}
						title={title}
						onClick={() => onUnsupportedLink(href ?? "")}
					>
						{children}
					</button>
				) : (
					<span>{children}</span>
				);
			},
			img({ src, alt, title }) {
				// Markdown image URLs must never dispatch requests to the workspace API.
				if (
					!linksRef.current.resolveWorkspaceHref &&
					typeof src === "string" &&
					resolveMarkdownHref(filePath, src).kind === "external" &&
					new URL(src).origin !== window.location.origin
				) {
					return <img src={src} alt={alt ?? ""} title={title} />;
				}
				return <span>{alt || "[image]"}</span>;
			},
			blockquote({ children, ...props }) {
				const alert = extractAlert(children);
				if (alert) {
					const config = alertKinds[alert.kind];
					return (
						<blockquote {...props} className={`${styles.alert} ${config.className}`}>
							<div className={styles.alertTitle}>{config.label}</div>
							{alert.content}
						</blockquote>
					);
				}
				return <blockquote {...props}>{children}</blockquote>;
			},
			pre({ children, ...props }): ReactElement {
				const block = extractCodeElement(children);
				if (block) return <FencedCodeBlock code={block.code} language={block.language} />;
				return <pre {...props}>{children}</pre>;
			},
			table({ children, ...props }) {
				return (
					<div className={styles.tableWrap}>
						<table {...props}>{children}</table>
					</div>
				);
			},
			input({ type, checked, ...props }) {
				if (type === "checkbox") {
					return <input {...props} type="checkbox" checked={Boolean(checked)} disabled readOnly />;
				}
				return <input {...props} type={type} />;
			},
		}),
		[filePath],
	);

	return (
		<article
			className={styles.markdownBody}
			data-unpadded={resolveWorkspaceHref ? "" : undefined}
			aria-label="Rendered Markdown"
		>
			{frontmatter.length > 0 && (
				<section className={styles.frontmatter} aria-label="Document frontmatter">
					<div className={styles.frontmatterTitle}>Frontmatter</div>
					<dl>
						{frontmatter.map(({ key, value }) => (
							<div key={key} style={{ display: "contents" }}>
								<dt>{key}</dt>
								<dd>{value}</dd>
							</div>
						))}
					</dl>
				</section>
			)}
			<ReactMarkdown remarkPlugins={remarkPlugins} components={components}>
				{content}
			</ReactMarkdown>
		</article>
	);
}
