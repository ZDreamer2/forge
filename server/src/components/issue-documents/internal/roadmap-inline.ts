// Index matching delimiters once: retrying a search from each unmatched `[` or
// `](` would make a single document monopolize the server's event loop.
function delimiters(source: string) {
	const end = new Int32Array(source.length);
	const nextRun = new Map<number, number>();
	const parentheses: number[] = [];
	let angle = -1;
	for (let i = source.length - 1; i >= 0; i--) {
		switch (source[i]) {
			case "`": {
				const after = i + 1;
				while (source[i - 1] === "`") i--;
				const length = after - i;
				end[i] = nextRun.get(length) ?? 0;
				nextRun.set(length, after);
				break;
			}
			case ")":
				parentheses.push(i);
				break;
			case ">":
				angle = i;
				break;
			case "(": {
				const close = parentheses.pop();
				if (source[i + 1] === "<" && angle > i && source[angle + 1] === ")") end[i] = angle + 2;
				else if (close !== undefined) end[i] = close + 1;
				break;
			}
		}
	}
	return end;
}

const folder = /^\d+-[\w.-]+\/$/;
const artifactPath = /^\d+-[\w.-]+\/(?:[\w.-]+\.md)?$/i;
const artifact =
	/^(?:ChunkPlan|CommitMessage|BuildReport|Verification|VerificationReport|DesignPrototype|IssueSpec|IssueRoadmap)\.md$/i;
const label = /^(?:plan|chunkplan|verification|delivery record|build report|commit message)$/i;
function navigation(text: string, destination: string) {
	const path = destination.split("#", 1)[0] ?? "";
	return (
		label.test(text) || folder.test(text) || folder.test(path) || artifact.test(path.slice(path.lastIndexOf("/") + 1))
	);
}

// Matched inner images are part of the outer link label. Skip their markup
// iteratively so even deeply nested labels visit each character only once.
function labelText(source: string, end: Int32Array, start: number, close: number) {
	const fragments: string[] = [];
	for (let i = start; i < close; i++) {
		const after = end[i];
		if (!after) continue;
		if (source[i] === "[") {
			fragments.push(source.slice(start, source[i - 1] === "!" ? i - 1 : i));
			start = i + 1;
		} else if (source[i] === "]") {
			fragments.push(source.slice(start, i));
			start = after;
			i = after - 1;
		}
	}
	fragments.push(source.slice(start, close));
	return fragments.join("");
}

const statusMarker =
	/^\(\s*(?:done|wip|in progress|skipped|dropped|cancelled|canceled|postponed|deferred|partial|pending|blocked|superseded|rolled back)\b/i;
type Part = { text: string; kind: "prose" | "link" | "reference" | "separator" | "space" | "status" };
function parts(source: string) {
	const result: Part[] = [];
	function plain(text: string) {
		for (const word of text.split(/(\s+|[—–·|,;]|\([^()]*\))/)) {
			if (!word) continue;
			if (statusMarker.test(word)) {
				result.push({ text: word, kind: "status" });
				continue;
			}
			const kind = /^\s/.test(word)
				? "space"
				: /^[—–·|,;-]$/.test(word)
					? "separator"
					: artifactPath.test(word)
						? "reference"
						: "prose";
			result.push({ text: word, kind });
		}
	}
	if (!/[`[]/.test(source)) {
		plain(source);
		return result;
	}
	const end = delimiters(source);
	const brackets: number[] = [];
	for (let i = 0; i < source.length; i++) {
		if (source[i] === "`") {
			const after = end[i];
			if (after) i = after - 1;
			else while (source[i + 1] === "`") i++;
		} else if (source[i] === "[") brackets.push(i);
		else if (source[i] === "]") {
			const open = brackets.pop();
			const stop = end[i + 1];
			if (open === undefined || source[i + 1] !== "(" || !stop) continue;
			end[open] = i;
			end[i] = stop;
			i = stop - 1;
		}
	}
	let start = 0;
	for (let i = 0; i < source.length; i++) {
		const after = end[i] ?? 0;
		if (source[i] === "`") {
			const begin = i;
			while (source[i + 1] === "`") i++;
			if (!after) continue;
			plain(source.slice(start, begin));
			const text = source.slice(begin, after);
			const width = i - begin + 1;
			result.push({ text, kind: artifactPath.test(text.slice(width, -width).trim()) ? "reference" : "prose" });
			start = after;
			i = after - 1;
		} else if (source[i] === "[" && after) {
			const stop = end[after + 1] ?? 0;
			const image = source[i - 1] === "!";
			plain(source.slice(start, image ? i - 1 : i));
			const text = labelText(source, end, i + 1, after);
			const destination = source.slice(after + 2, stop - 1).replace(/^<|>$/g, "");
			result.push({ text, kind: image ? "prose" : navigation(text, destination) ? "reference" : "link" });
			i = stop - 1;
			start = stop;
		}
	}
	plain(source.slice(start));
	return result;
}

function navigationSuffix(tokens: Part[], prefixed: boolean) {
	let reference = false;
	let cut = tokens.length;
	let i = tokens.length - 1;
	for (; i >= 0; i--) {
		const token = tokens[i];
		if (!token || token.kind === "space") continue;
		if (token.kind === "reference" || (prefixed && token.kind === "link")) reference = true;
		else if (token.kind === "separator") {
			const spaced = tokens[i - 1]?.kind === "space" && tokens[i + 1]?.kind === "space";
			if (reference && (/^[—–·|]$/.test(token.text) || (token.text === "-" && spaced))) cut = i;
		} else {
			if (reference && token.text.endsWith(".") && tokens[i + 1]?.kind === "space") cut = i + 1;
			break;
		}
	}
	const referenceOnly = reference && (i < 0 || (prefixed && i === 0));
	return { cut, referenceOnly };
}

function render(tokens: Part[]) {
	return tokens
		.map((part) => part.text)
		.join("")
		.trim();
}

export function inline(source: string) {
	const tokens = parts(source);
	const prefixed = /^(?:plan|verification|artifacts):\s/i.test(source);
	return { text: render(tokens), referenceOnly: navigationSuffix(tokens, prefixed).referenceOnly };
}

export function inlineTitle(source: string, chunk: boolean) {
	const tokens = parts(source);
	if (chunk) tokens.length = navigationSuffix(tokens, false).cut;
	// Only authored prose can carry status, never a link label or image alt.
	let marker: string | undefined;
	let repeated = false;
	while (tokens.length) {
		const last = tokens.at(-1);
		if (last?.kind === "status") {
			repeated = marker !== undefined;
			marker = last.text;
		} else if (last?.kind !== "space") break;
		tokens.pop();
	}
	const { referenceOnly } = navigationSuffix(tokens, false);
	return { title: render(tokens), referenceOnly, marker, repeated };
}
