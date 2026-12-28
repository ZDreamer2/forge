(() => {
	const $ = (id) => document.getElementById(id);
	const escapeHtml = (value) =>
		String(value).replace(
			/[&<>"']/g,
			(char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
		);
	const fixtures = window.forgeFixtures;
	const comparison = window.forgeComparison;
	const feedback = window.forgeFeedback;
	let selected = "";
	let mode = "unified";
	let mdViewMode = "rendered";
	let expandedContext = false;
	const closed = new Set();
	const initializedFolders = new Set();
	const types = { code: "Code", tests: "Tests", doc: "Docs", config: "Config", assets: "Assets" };
	const importance = { high: "High", medium: "Medium", low: "Low", none: "None" };
	const enabled = { type: new Set(Object.keys(types)), importance: new Set(["high", "medium", "low"]) };
	const files = () => {
		const active = comparison.read();
		if (active.type !== "working") return active.files ?? [];
		return $("scenario").value === "empty"
			? []
			: $("scenario").value === "large"
				? window.forgeLargeFixtures
				: fixtures;
	};
	let selectedFolder = null;
	let signalsOpen = false;
	let folders = new Map();
	const visibleFiles = () =>
		files().filter((file) => enabled.type.has(file.type) && enabled.importance.has(file.importance));
	const totals = (entries) => ({
		added: entries.reduce((sum, file) => sum + file.added, 0),
		removed: entries.reduce((sum, file) => sum + file.removed, 0),
	});
	function breakdown(entries) {
		const columns = Object.entries(importance).filter(([key]) => entries.some((file) => file.importance === key));
		columns.unshift(["all", "All"]);
		const rows = Object.entries(types).filter(([key]) => entries.some((file) => file.type === key));
		rows.unshift(["all", "All"]);
		return `<table aria-label="Type by importance"><thead><tr><th scope="col">Type / Importance</th>${columns.map(([key, name]) => `<th scope="col"${key === "all" ? ' class="matrix-total"' : ""}><span class="matrix-label">${name}</span></th>`).join("")}</tr></thead><tbody>${rows
			.map(
				([type, name]) =>
					`<tr${type === "all" ? ' class="matrix-total"' : ""}><th scope="row"><span class="matrix-label">${name}</span></th>${columns
						.map(([level]) => {
							const matching = entries.filter(
								(file) => (type === "all" || file.type === type) && (level === "all" || file.importance === level),
							);
							const count = totals(matching);
							return `<td${level === "all" ? ' class="matrix-total"' : ""}>${matching.length ? `<span class="matrix-values" aria-label="${matching.length} files, ${count.added} added lines, ${count.removed} removed lines"><span>${matching.length}</span><span class="matrix-separator"> / </span><span class="added">+${count.added}</span><span class="matrix-separator"> / </span><span class="removed">−${count.removed}</span></span>` : '<span class="matrix-empty" aria-label="No matching files">—</span>'}</td>`;
						})
						.join("")}</tr>`,
			)
			.join("")}</tbody></table>`;
	}
	function icon(file) {
		const extension = file.path.split(".").pop().toLowerCase();
		const name =
			file.type === "tests"
				? "test-ts"
				: { tsx: "react_ts", ts: "typescript", css: "css", md: "markdown", png: "image", yaml: "yaml", yml: "yaml" }[
						extension
					] || "document";
		return window.forgeIcons[name];
	}
	function counters(entries) {
		const count = totals(entries);
		return `<span class="line-counts" aria-label="${count.removed} removed lines, ${count.added} added lines"><span class="removed">${count.removed ? `−${count.removed}` : ""}</span><span class="added">${count.added ? `+${count.added}` : ""}</span></span>`;
	}
	const isMarkdown = (path) => /\.md$/i.test(path);
	const formatKiB = (bytes) => (bytes / 1024).toFixed(1);
	function characterMarker(file) {
		if (!isMarkdown(file.path)) return "";
		const size = file.markdownBytes;
		if (size == null) {
			return '<span class="character-marker" aria-label="Markdown size unavailable">—</span>';
		}
		const { base, current } = size;
		if (base == null && current != null) {
			const formatted = formatKiB(current);
			return `<span class="character-marker" aria-label="Markdown size: ${formatted} KiB (added)">${formatted}</span>`;
		}
		if (base != null && current == null) {
			const formatted = formatKiB(base);
			return `<span class="character-marker" aria-label="Markdown size: ${formatted} KiB (deleted)">${formatted}</span>`;
		}
		if (base == null && current == null) {
			return '<span class="character-marker" aria-label="Markdown size unavailable">—</span>';
		}
		const baseFormatted = formatKiB(base);
		const deltaBytes = current - base;
		const deltaFormatted = formatKiB(Math.abs(deltaBytes));
		if (deltaBytes === 0 || deltaFormatted === "0.0") {
			const note = deltaBytes === 0 ? "unchanged" : "minor change";
			return `<span class="character-marker" aria-label="Markdown size: ${baseFormatted} KiB (${note})">${baseFormatted}</span>`;
		}
		const sign = deltaBytes > 0 ? "+" : "−";
		const spokenSign = deltaBytes > 0 ? "+" : "-";
		return `<span class="character-marker" aria-label="Markdown size: ${baseFormatted} KiB, ${spokenSign}${deltaFormatted} KiB">${baseFormatted}${sign}<span class="character-marker-delta">${deltaFormatted}</span></span>`;
	}
	function resolveRelativePath(basePath, target) {
		const parts = basePath.split("/");
		parts.pop();
		for (const segment of target.split("/")) {
			if (!segment || segment === ".") continue;
			if (segment === "..") parts.pop();
			else parts.push(segment);
		}
		return parts.join("/");
	}
	function renderInlineMarkdown(text, filePath, links = true) {
		const tokens = [];
		const hold = (html) => {
			tokens.push(html);
			return `@@FORGE_MD_${tokens.length - 1}@@`;
		};
		let out = escapeHtml(text);
		out = out.replace(/``([\s\S]+?)``/g, (_, code) => hold(`<code>${code.trim()}</code>`));
		out = out.replace(/`([^`]+)`/g, (_, code) => hold(`<code>${code}</code>`));
		out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
			if (!links) return label;
			if (/^https?:\/\//i.test(href)) {
				return hold(`<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`);
			}
			const resolved = resolveRelativePath(filePath, href.split("#")[0]);
			return hold(`<a href="#" data-md-link="${escapeHtml(resolved)}">${label}</a>`);
		});
		out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
		out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");
		return out.replace(/@@FORGE_MD_(\d+)@@/g, (_, index) => tokens[Number(index)]);
	}
	function renderMarkdownHtml(source, filePath) {
		const lines = source.replace(/\r\n?/g, "\n").split("\n");
		let index = 0;
		const parts = [];
		function bulletList(indent) {
			const items = [];
			let isTaskList = false;
			while (index < lines.length) {
				const bullet = lines[index].match(/^(\s*)[-*]\s+(.*)$/);
				if (!bullet || bullet[1].length < indent) break;
				if (bullet[1].length > indent) {
					items[items.length - 1] += bulletList(bullet[1].length);
					continue;
				}
				index++;
				const task = bullet[2].match(/^\[([ xX])\]\s+(.+)$/);
				if (task) {
					isTaskList = true;
					items.push(
						`<li class="md-task-item"><input type="checkbox" disabled${task[1].toLowerCase() === "x" ? " checked" : ""}><span>${renderInlineMarkdown(task[2], filePath)}</span>`,
					);
				} else items.push(`<li data-md-line="${index}">${renderInlineMarkdown(bullet[2], filePath)}`);
			}
			return `<ul${isTaskList ? ' class="md-task-list"' : ""}>${items.map((item) => `${item}</li>`).join("")}</ul>`;
		}
		if (lines[0] === "---") {
			const end = lines.indexOf("---", 1);
			if (end > 0) {
				const entries = lines
					.slice(1, end)
					.map((line) => line.match(/^([^:]+):\s*(.*)$/))
					.filter(Boolean);
				if (entries.length) {
					parts.push(
						`<section class="md-frontmatter" aria-label="Document frontmatter"><div class="md-frontmatter-title">Frontmatter</div><dl>${entries
							.map(([, key, value]) => `<dt>${escapeHtml(key.trim())}</dt><dd>${escapeHtml(value.trim())}</dd>`)
							.join("")}</dl></section>`,
					);
				}
				index = end + 1;
			}
		}
		while (index < lines.length) {
			const line = lines[index];
			if (!line.trim()) {
				index++;
				continue;
			}
			const fence = line.match(/^```(\S*)\s*$/);
			if (fence) {
				const lang = fence[1];
				const codeLines = [];
				index++;
				while (index < lines.length && !/^```\s*$/.test(lines[index])) {
					codeLines.push(lines[index]);
					index++;
				}
				if (index < lines.length) index++;
				parts.push(
					`<pre>${lang ? `<div class="md-code-lang">${escapeHtml(lang)}</div>` : ""}<code>${escapeHtml(codeLines.join("\n"))}</code></pre>`,
				);
				continue;
			}
			const heading = line.match(/^(#{1,4})\s+(.+)$/);
			if (heading) {
				const level = heading[1].length;
				parts.push(`<h${level}>${renderInlineMarkdown(heading[2], filePath)}</h${level}>`);
				index++;
				continue;
			}
			if (/^---+$/.test(line.trim())) {
				parts.push("<hr>");
				index++;
				continue;
			}
			if (line.startsWith(">")) {
				const quoteLines = [];
				while (index < lines.length && lines[index].startsWith(">")) {
					quoteLines.push(lines[index].replace(/^>\s?/, ""));
					index++;
				}
				const alert = quoteLines[0]?.match(/^\[!(NOTE|WARNING|TIP|IMPORTANT|CAUTION)\]$/i);
				if (alert) {
					const kind = alert[1].toLowerCase();
					const body = quoteLines
						.slice(1)
						.filter(Boolean)
						.map((entry) => `<p>${renderInlineMarkdown(entry, filePath)}</p>`)
						.join("");
					parts.push(
						`<blockquote class="md-alert md-alert-${kind}"><div class="md-alert-title">${escapeHtml(alert[1].toUpperCase())}</div>${body}</blockquote>`,
					);
				} else {
					parts.push(`<blockquote><p>${renderInlineMarkdown(quoteLines.join(" "), filePath)}</p></blockquote>`);
				}
				continue;
			}
			if (
				line.includes("|") &&
				index + 1 < lines.length &&
				/^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(lines[index + 1])
			) {
				const parseCells = (raw) =>
					raw
						.trim()
						.replace(/^\||\|$/g, "")
						.split("|")
						.map((cell) => cell.trim());
				const headerCells = parseCells(line);
				index += 2;
				const bodyRows = [];
				while (index < lines.length && lines[index].includes("|") && lines[index].trim()) {
					bodyRows.push(parseCells(lines[index]));
					index++;
				}
				parts.push(
					`<table><thead><tr>${headerCells.map((cell) => `<th>${renderInlineMarkdown(cell, filePath)}</th>`).join("")}</tr></thead><tbody>${bodyRows
						.map(
							(cells) => `<tr>${cells.map((cell) => `<td>${renderInlineMarkdown(cell, filePath)}</td>`).join("")}</tr>`,
						)
						.join("")}</tbody></table>`,
				);
				continue;
			}
			const bullet = line.match(/^(\s*)[-*]\s+/);
			if (bullet) {
				parts.push(bulletList(bullet[1].length));
				continue;
			}
			if (/^\s*\d+\.\s+/.test(line)) {
				const items = [];
				while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
					items.push(`<li>${renderInlineMarkdown(lines[index].replace(/^\s*\d+\.\s+/, ""), filePath)}</li>`);
					index++;
				}
				parts.push(`<ol>${items.join("")}</ol>`);
				continue;
			}
			const paragraph = [];
			while (
				index < lines.length &&
				lines[index].trim() &&
				!/^(```|#{1,4}\s|>|\s*[-*]\s+|\s*\d+\.\s+|---+$)/.test(lines[index])
			) {
				paragraph.push(lines[index]);
				index++;
			}
			parts.push(`<p>${renderInlineMarkdown(paragraph.join(" "), filePath)}</p>`);
		}
		return parts.join("");
	}
	window.forgeMarkdown = renderMarkdownHtml;
	window.forgeInlineMarkdown = renderInlineMarkdown;
	function fileViewText(file) {
		if (typeof file.content === "string") return file.content;
		if (!file.lines?.length) return null;
		const visibleLines =
			file.kind === "D" ? file.lines.filter(([sign]) => sign !== "+") : file.lines.filter(([sign]) => sign !== "-");
		return visibleLines.map(([, code]) => code).join("\n");
	}
	function renderCodeLines(text, start, side) {
		return text
			.replace(/\r\n?/g, "\n")
			.split("\n")
			.map(
				(line, index) =>
					`<div class="file-view-row" data-review-side="${side}" data-review-line="${index + start}"><span class="num">${index + start}</span><span class="code">${escapeHtml(line)}</span></div>`,
			)
			.join("");
	}
	const within = (path, scope) => !scope || scope === "." || path === scope || path.startsWith(`${scope}/`);
	const directSignals = (entry, folder = false) =>
		(entry.signals || []).map((signal) => ({ ...signal, path: entry.path, repo: entry.repo, folder }));
	function scopeSignals(path) {
		if (comparison.read().type !== "working") return [];
		if (!files().length) return [];
		return [
			...files()
				.filter((file) => within(file.path, path))
				.flatMap((file) => directSignals(file)),
			...(window.forgeFolderSignals || [])
				.filter((folder) => within(folder.path, path))
				.flatMap((folder) => directSignals(folder, true)),
		];
	}
	function signalIcon(severity) {
		return severity === "warning"
			? '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2 19 18H1z"/><path d="M10 7v5m0 3v.2"/></svg>'
			: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8"/><path d="M10 9v5m0-8v.2"/></svg>';
	}
	function signalMessage({ message, messageEmphasis }) {
		if (!messageEmphasis) return escapeHtml(message);
		const { start, end } = messageEmphasis;
		return `${escapeHtml(message.slice(0, start))}<strong>${escapeHtml(message.slice(start, end))}</strong>${escapeHtml(message.slice(end))}`;
	}
	function signalTable(records, interactive = false) {
		const visible = new Set(visibleFiles().map((file) => file.path));
		return `<table class="signal-table"><colgroup><col class="signal-severity-column"><col class="signal-path-column"><col></colgroup><thead><tr><th scope="col" aria-label="Severity"></th><th scope="col">Path</th><th scope="col">Message</th></tr></thead><tbody>${records
			.map((record) => {
				const hidden = !record.folder && !visible.has(record.path);
				const path = record.path + (record.folder && !record.path.endsWith("/") ? "/" : "");
				const pathLabel =
					interactive && !record.folder
						? `<button class="text-button" data-open-signal-file="${escapeHtml(record.path)}">${escapeHtml(path)}</button>`
						: `<code>${escapeHtml(path)}</code>`;
				const metadata = interactive
					? `<div class="signal-meta"><span>${escapeHtml(record.handler)}</span>${record.location ? `<span>${record.location.side === "base" ? "Base" : "Current"} · line ${record.location.line}${record.location.column ? `:${record.location.column}` : ""}</span>` : ""}${hidden ? `<button class="text-button" data-reveal-signal="${escapeHtml(record.path)}">Reveal file</button>` : ""}</div>`
					: "";
				return `<tr class="signal-${record.severity}"><td class="signal-severity"><span class="signal-severity-icon" role="img" aria-label="${record.severity === "warning" ? "Warning" : "Notice"}" title="${record.severity === "warning" ? "Warning" : "Notice"}">${signalIcon(record.severity)}</span></td><td class="signal-path">${pathLabel}${hidden ? '<span class="signal-filtered">Filtered out</span>' : ""}</td><td class="signal-message-cell">${signalMessage(record)}${metadata}</td></tr>`;
			})
			.join("")}</tbody></table>`;
	}
	function signalBadges(records, target, folder = false, sourcePath = target) {
		return ["warning", "notice"]
			.map((severity) => {
				const entries = records.filter((record) => record.severity === severity);
				if (!entries.length) return "";
				const inheritedOnly = folder && !entries.some((record) => record.folder && record.path === sourcePath);
				const symbol = signalIcon(severity);
				const summary = signalTable(records);
				return `<button class="signal-badge signal-${severity}${inheritedOnly ? " signal-inherited" : ""}" data-signal-target="${escapeHtml(target)}" data-signal-folder="${folder}" data-tooltip="${escapeHtml(summary)}" aria-label="${entries.length} ${severity}${entries.length > 1 ? "s" : ""}${inheritedOnly ? " in descendants" : ""}; show analysis messages">${symbol}</button>`;
			})
			.join("");
	}
	function renderSignals() {
		const file = files().find((file) => file.path === selected);
		const records = selectedFolder ? scopeSignals(selectedFolder.path) : file ? directSignals(file) : [];
		const host = $("file-signals");
		if (!records.length) {
			host.innerHTML = "";
			return;
		}
		const visible = new Set(visibleFiles().map((file) => file.path));
		const warnings = records.filter((record) => record.severity === "warning").length;
		const notices = records.length - warnings;
		const hiddenCount = records.filter((record) => !record.folder && !visible.has(record.path)).length;
		const label = [
			warnings ? `${warnings} warning${warnings > 1 ? "s" : ""}` : "",
			notices ? `${notices} notice${notices > 1 ? "s" : ""}` : "",
		]
			.filter(Boolean)
			.join(" · ");
		host.innerHTML = `<details id="signal-details" class="signal-panel" ${signalsOpen ? "open" : ""}><summary>${label}${hiddenCount ? `<span class="signal-filter-summary">${hiddenCount} on filtered-out files</span>` : ""}</summary><div class="signal-list">${signalTable(records, true)}</div></details>`;
		$("signal-details").addEventListener("toggle", (event) => {
			if (event.target.isConnected) signalsOpen = event.target.open;
		});
	}
	function selectFolder(key, force = false) {
		const node = folders.get(key);
		if (!node) return;
		select(key, { path: node.path, label: node.name }, force);
		return node.path;
	}
	function revealSignalFile(path) {
		const file = files().find((file) => file.path === path);
		if (!file) return;
		enabled.type.add(file.type);
		enabled.importance.add(file.importance);
		renderTree();
		for (const key of closed) {
			if (within(path, key.slice("folder:".length))) closed.delete(key);
		}
		select(path, null, true);
		signalsOpen = true;
		renderFilters();
		renderTree();
		renderFile();
	}
	function renderFilters() {
		for (const [field, values] of [
			["type", types],
			["importance", importance],
		]) {
			const host = $(field === "type" ? "type-filters" : "importance-filters");
			host.innerHTML =
				`<legend>${field === "type" ? "Type" : "Importance"}</legend>` +
				Object.entries(values)
					.map(
						([key, label]) =>
							`<button class="filter-toggle" data-dimension="${field}" data-value="${key}" aria-pressed="${enabled[field].has(key)}">${label}</button>`,
					)
					.join("");
		}
	}
	function renderTree() {
		const active = comparison.read();
		const all = files();
		const visible = visibleFiles();
		folders = new Map();
		if (active.loading) {
			$("count").textContent = "";
			$("visible-summary").textContent = "";
			$("tree").innerHTML = '<div class="empty" role="status">Loading comparison…</div>';
			return;
		}
		if (active.error) {
			$("count").textContent = "";
			$("visible-summary").textContent = "";
			$("tree").innerHTML =
				`<div class="empty comparison-error" role="alert"><strong>Could not open comparison</strong><p>${escapeHtml(active.error)}</p><div class="recovery-actions"><button type="button" data-retry-comparison>Retry</button><button type="button" popovertarget="comparison-picker">Change comparison</button></div></div>`;
			return;
		}
		$("count").textContent =
			`· ${visible.length} of ${all.length}${active.type === "working" && $("scenario").value === "failed" ? " · Stale" : ""}`;
		const shown = [];
		const repositories = new Map(fixtures.map((file) => [file.root, file.repo]));
		const codebases = new Map(window.forgeCodebases.map((codebase) => [codebase.root, codebase]));
		const makeFolder = (name, path) => ({
			name,
			path,
			repository: repositories.get(path),
			codebase: codebases.get(path),
			children: new Map(),
			files: [],
			entries: [],
		});
		const root = makeFolder($("workspace-name").textContent, ".");
		for (const file of visible) {
			const parts = file.path.split("/");
			parts.pop();
			let parent = root;
			let path = "";
			root.entries.push(file);
			for (const name of parts) {
				path = path ? `${path}/${name}` : name;
				if (!parent.children.has(name)) parent.children.set(name, makeFolder(name, path));
				parent = parent.children.get(name);
				parent.entries.push(file);
			}
			parent.files.push(file);
		}
		function prepare(node, depth = 0) {
			// Compact chains of directories while keeping a single canonical path per row.
			while (!node.repository && !node.codebase && !node.files.length && node.children.size === 1 && depth > 0) {
				const child = [...node.children.values()][0];
				if (child.repository || child.codebase) break;
				node = { ...child, name: `${node.name}/${child.name}` };
			}
			const key = `folder:${node.path}`;
			node.importance =
				["high", "medium", "low", "none"].find((level) => node.entries.some((file) => file.importance === level)) ||
				"none";
			if (!initializedFolders.has(key)) {
				initializedFolders.add(key);
				if (node.importance === "low" || node.importance === "none") closed.add(key);
			}
			folders.set(key, node);
			node.children = new Map([...node.children].map(([name, child]) => [name, prepare(child, depth + 1)]));
			return node;
		}
		function branch(node, depth = 0) {
			const key = `folder:${node.path}`;
			const folderImportance = node.importance;
			const homogeneous =
				node.entries.length && node.entries.every((file) => file.kind === node.entries[0].kind)
					? node.entries[0].kind
					: "M";
			const folderRow = `<div class="tree-row folder-row ${node.repository ? "repository-row" : ""} change-${homogeneous} importance-${folderImportance} ${selected === key ? "active" : ""}" style="--depth:${depth}"><button class="disclosure" data-toggle="${escapeHtml(key)}" aria-label="${closed.has(key) ? "Expand" : "Collapse"} ${escapeHtml(node.name)}" aria-expanded="${!closed.has(key)}">${closed.has(key) ? "▸" : "▾"}</button>${window.forgeIcons["folder-neutral"]}<span class="folder-name-group"><button class="node-label" data-folder="${escapeHtml(key)}" aria-pressed="${selected === key}">${escapeHtml(node.name)}</button>${node.codebase ? `<button class="codebase-boundary" aria-label="${escapeHtml(node.codebase.name)} codebase; guide: ${escapeHtml(node.codebase.directory)}" data-tooltip="${escapeHtml(`<b>${escapeHtml(node.codebase.name)}</b> codebase<br>Guide: <code>${escapeHtml(node.codebase.directory)}</code>`)}">c</button>` : ""}</span>${signalBadges(scopeSignals(node.path), key, true, node.path)}${counters(node.entries)}</div>`;
			if (closed.has(key)) return folderRow;
			shown.push(...node.files);
			return (
				folderRow +
				[...node.children.values()].map((child) => branch(child, depth + 1)).join("") +
				node.files
					.map(
						(file) =>
							`<div class="tree-row change-${file.kind} importance-${file.importance} ${selected === file.path ? "active" : ""}" style="--depth:${depth + 1}"><span class="disclosure-spacer"></span>${icon(file)}<span class="file-name-group"><button class="node-label" data-file="${escapeHtml(file.path)}" aria-pressed="${selected === file.path}">${escapeHtml(file.path.split("/").pop())}</button>${characterMarker(file)}</span>${signalBadges(directSignals(file), file.path)}${counters([file])}</div>`,
					)
					.join("")
			);
		}
		$("tree").innerHTML = visible.length
			? branch(prepare(root))
			: '<div class="empty"><strong>No matching changes</strong>Adjust the type or importance filters.</div>';
		$("visible-summary").innerHTML =
			`<span class="shown-label" tabindex="0" data-tooltip="Line changes in matching files exposed by expanded folders. Collapsed descendants are excluded; scrolling does not affect totals.">Shown</span>${counters(shown)}`;
		const selectedFile = all.find((file) => file.path === selected);
		if (selected && !visible.some((file) => file.path === selected) && !folders.has(selected)) {
			$("tree").insertAdjacentHTML(
				"afterbegin",
				`<div class="selection-note">${selectedFile ? "Selected file" : "Selection"} is outside the current filters. <button class="text-button" data-clear-selection>Clear selection</button></div>`,
			);
		}
	}

	function folderLocation(path) {
		const repositories = [...new Map(fixtures.map((file) => [file.root, file.repo]))]
			.filter(([root]) => within(path, root))
			.sort(([a], [b]) => b.length - a.length);
		const project = window.forgeCodebases
			.filter((codebase) => within(path, codebase.root))
			.sort((a, b) => b.root.length - a.root.length)[0];
		const guides = new Map(window.forgeGuides.map((guide) => [guide.id, guide]));
		const seen = new Set();
		const rows = [];
		function visit(id, source, parentSource) {
			if (seen.has(id)) return;
			const guide = guides.get(id);
			seen.add(id);
			for (const parent of guide.parents) visit(parent, parentSource, parentSource);
			rows.push({ ...guide, source });
		}
		visit("workspace", "Workspace", "Workspace parent");
		if (project) visit(project.id, "Project folder", "Project parent");
		const rootLink = (root) =>
			root === undefined
				? "—"
				: `<button class="location-root" data-location-root="${escapeHtml(root)}">${root === "." ? "Workspace" : escapeHtml(root)}</button>`;
		return `<section class="folder-context" aria-label="Folder context"><h3>Context</h3>${repositories.length ? `<p class="folder-repository">Repository: <strong>${escapeHtml(repositories[0][1])}</strong> · ${rootLink(repositories[0][0])}</p>` : ""}<table class="folder-location"><caption>Forge guidance <button class="context-help" aria-label="About Forge guidance order" data-tooltip="Application order: parents before consumers, shared guides once. Folder ancestry alone does not imply inherited guidance.">ⓘ</button></caption><thead><tr><th scope="col">Guide / scope</th><th scope="col">Source</th><th scope="col">Root</th></tr></thead><tbody>${rows.map((row) => `<tr data-guide="${escapeHtml(row.id)}"${row.id === "workspace" ? ' class="workspace-guide"' : ""}><th scope="row"><span class="guide-name" tabindex="0" data-tooltip="Guide directory: ${escapeHtml(row.directory)}">${escapeHtml(row.name)}</span></th><td>${row.source}</td><td>${rootLink(row.root)}</td></tr>`).join("")}</tbody></table></section>`;
	}

	function pathHeader(path, folder = false) {
		const parts = path === "." ? ["Workspace"] : path.split("/");
		return `<h2 class="workspace-file-path" aria-label="${escapeHtml(path)}">${parts
			.map((part, index) => {
				const prefix = path === "." ? "." : parts.slice(0, index + 1).join("/");
				const label = index === parts.length - 1 ? `<strong>${escapeHtml(part)}</strong>` : escapeHtml(part);
				return `<span class="path-copy" role="button" tabindex="0" data-copy-prefix="${escapeHtml(prefix)}" aria-label="Copy ${escapeHtml(prefix)}" data-tooltip="${escapeHtml(`<code>${escapeHtml(prefix)}</code><br><b>Click</b> · Copy path<br><b>Drag</b> · Select text`)}">${label}</span>${index < parts.length - 1 || folder ? "/" : ""}`;
			})
			.join("")}</h2>`;
	}

	function renderFile() {
		renderSelection();
		window.forgeReview.annotate(mode);
	}
	function renderSelection() {
		renderSignals();
		const active = comparison.read();
		const synthetic =
			active.type === "chunk-plan"
				? '<span class="synthetic-marker" title="Synthetic preview — not implementation changes">Synthetic preview</span>'
				: "";
		if (active.loading) {
			$("file-header").innerHTML = "<h2>Overview</h2>";
			$("diff").textContent = "";
			return;
		}
		if (active.error) {
			$("file-header").innerHTML = "<h2>Overview</h2>";
			$("diff").innerHTML = '<div class="empty">Recover or change the comparison to review its files.</div>';
			return;
		}
		if (selectedFolder) {
			const entries = visibleFiles().filter((file) => within(file.path, selectedFolder.path));
			$("file-header").innerHTML =
				`<div class="selected-file-bar">${pathHeader(selectedFolder.path, true)}${synthetic}</div>`;
			const allEntries = files().filter((file) => within(file.path, selectedFolder.path));
			const count = totals(entries);
			$("diff").innerHTML =
				`<section class="folder-details" aria-label="Folder changes">${folderLocation(selectedFolder.path)}<div class="folder-breakdowns"><h3 class="matrix-heading"><span class="matrix-title" tabindex="0" data-tooltip="Files / added lines / removed lines">Type × importance</span>${entries.length !== allEntries.length || !entries.length ? ` <span class="matrix-scope" tabindex="0" data-tooltip="Matching files out of all changed descendants, including nested repositories. Folder expansion does not affect these totals.">${entries.length} of ${allEntries.length} files</span>` : ""}</h3>${!entries.length ? '<p class="folder-empty">No changes match the current filters.</p>' : `${!count.added && !count.removed ? '<p class="folder-empty">No line changes. Binary files and pure renames still count as changed files.</p>' : ""}${breakdown(entries)}`}</div></section>`;
			return;
		}
		const file = files().find((entry) => entry.path === selected);
		if (!file) {
			$("file-header").innerHTML = "<h2>Overview</h2>";
			let detail;
			if (active.type === "chunk-plan") {
				detail = `<strong>${escapeHtml(active.title)}</strong><p>Synthetic preview — not implementation changes. The hunks show planned file actions and purpose notes.</p><code>${escapeHtml(active.path)}</code>`;
			} else if (active.type === "gitlab-mr") {
				detail = `<strong>${escapeHtml(active.title)}</strong><p>GitLab MR in ${escapeHtml(active.repo)}. Select a changed file to inspect its patch.</p>`;
			} else if (active.type === "git-commits") {
				const single = active.mode === "single";
				const baseline = active.rootCommit ? "the empty tree" : "its first parent";
				const scope = single
					? `<code>${escapeHtml(active.commit)}</code> compared with ${baseline}`
					: `<code>${escapeHtml(active.base)}</code> → <code>${escapeHtml(active.head)}</code>`;
				detail = `<strong>${single ? "Single commit" : "Commit range"}</strong><p>Repository: <code>${escapeHtml(active.repo)}</code> · ${scope}</p>${files().length ? "Select a changed file to inspect its patch." : "No changes between these snapshots."}`;
			} else {
				$("file-header").innerHTML = "<h2>Workspace changes</h2>";
				detail = `<strong>${files().length ? "Select a change" : "A clear workspace"}</strong>${files().length ? "Select a file or folder in the sidebar to read its changes." : "There are no changes in this example."}`;
			}
			$("diff").innerHTML =
				`<div class="${active.type === "working" ? "review-orientation" : "empty comparison-overview"}">${selected ? "<p><strong>File is unavailable</strong> It isn’t in this comparison. Select another file from the sidebar.</p>" : ""}${detail}</div>`;
			return;
		}
		const kind = { M: "Modified", A: "Added", D: "Deleted", R: "Renamed" }[file.kind];
		const renameNote = file.from
			? `<div class="rename-note">Renamed from <code>${escapeHtml(file.from)}</code></div>`
			: "";
		const viewText = fileViewText(file);
		// Most fixtures reuse a patch excerpt as the raw file. Keep its coordinates consistent.
		const start = file.kind === "M" ? 18 : 1;
		const rawLines = () =>
			renderCodeLines(viewText, file.content === undefined ? start : 1, file.kind === "D" ? "Base" : "Current");
		const canToggleMode = !file.message || viewText !== null;
		$("file-header").innerHTML =
			`<div class="selected-file-bar">${pathHeader(file.path)}${synthetic}${canToggleMode ? `<div class="segments" aria-label="File view mode"><button data-mode="unified" class="${mode === "unified" ? "active" : ""}" aria-pressed="${mode === "unified"}">Unified</button><button data-mode="split" class="${mode === "split" ? "active" : ""}" aria-pressed="${mode === "split"}">Split</button><button data-mode="view" class="${mode === "view" ? "active" : ""}" aria-pressed="${mode === "view"}">View</button></div>` : ""}</div>`;
		if (mode === "view") {
			if (viewText === null) {
				$("diff").innerHTML =
					`${renameNote}<div class="empty"><strong>${synthetic ? "Preview unavailable" : `${kind} file`}</strong>${escapeHtml(file.message || "File content is unavailable.")}</div>`;
				return;
			}
			const deletedNotice =
				file.kind === "D" ? '<p class="view-notice">Deleted file — showing baseline content.</p>' : "";
			if (isMarkdown(file.path)) {
				const toolbar = `<div class="view-toolbar"><span class="view-toolbar-label">${mdViewMode === "rendered" ? "Markdown preview" : "Markdown source"}</span><div class="segments segments-compact" aria-label="Markdown view"><button data-md-mode="rendered" class="${mdViewMode === "rendered" ? "active" : ""}" aria-pressed="${mdViewMode === "rendered"}">Rendered</button><button data-md-mode="raw" class="${mdViewMode === "raw" ? "active" : ""}" aria-pressed="${mdViewMode === "raw"}">Markdown</button></div></div>`;
				const body =
					mdViewMode === "rendered"
						? `<article class="markdown-body">${renderMarkdownHtml(viewText, file.path)}</article>`
						: rawLines();
				$("diff").innerHTML = `${renameNote}${deletedNotice}<div class="view-card">${toolbar}${body}</div>`;
				return;
			}
			$("diff").innerHTML = `${renameNote}${deletedNotice}<div class="view-card">${rawLines()}</div>`;
			return;
		}
		if (file.message) {
			$("diff").innerHTML =
				`${renameNote}<div class="empty"><strong>${synthetic ? "Preview unavailable" : `${kind} file`}</strong>${escapeHtml(file.message)}</div>`;
			return;
		}
		let oldLine = start,
			newLine = start;
		const rows = file.lines.map(([sign, code]) => ({
			sign,
			code,
			old: sign === "+" ? "" : oldLine++,
			current: sign === "-" ? "" : newLine++,
		}));
		const row = (entry, side) => {
			const base = side === "old" || entry.sign === "-";
			const line = base ? entry.old : entry.current;
			const numbers = side ? [line] : [entry.old, entry.current];
			const kind = entry.sign === "+" ? "ins" : entry.sign === "-" ? "del" : "";
			return `<div class="code-row ${kind}" data-review-side="${base ? "Base" : "Current"}" data-review-line="${line}">${numbers.map((n) => `<span class="num">${n}</span>`).join("")}<span class="sign">${escapeHtml(entry.sign)}</span><span class="code">${escapeHtml(entry.code)}</span></div>`;
		};
		const body =
			mode === "unified"
				? rows.map((entry) => row(entry)).join("")
				: `<div class="split"><div>${rows
						.filter((entry) => entry.sign !== "+")
						.map((entry) => row(entry, "old"))
						.join("")}</div><div>${rows
						.filter((entry) => entry.sign !== "-")
						.map((entry) => row(entry, "current"))
						.join("")}</div></div>`;
		$("diff").innerHTML =
			`${renameNote}<div class="diff-card">${expandedContext ? '<div class="hunk">Context expanded</div>' : '<button class="context-button" id="context">↕ Reveal omitted context</button>'}${body}</div>`;
	}

	function render() {
		comparison.renderLabel();
		renderFilters();
		renderTree();
		renderFile();
	}
	function refresh() {
		if (document.querySelector(".review").hidden) return;
		if (comparison.read().type === "working" && $("scenario").value === "failed") {
			render();
			feedback.show({
				id: "refresh",
				severity: "error",
				text: "Refresh failed. Showing stale example data.",
				action: {
					label: "Retry",
					run: () => {
						$("scenario").value = "normal";
						$("refresh").click();
						$("refresh").focus();
					},
				},
			});
			return;
		}
		feedback.clear("refresh");
		comparison.refresh();

		render();
	}
	document.querySelector(".filter-bar").addEventListener("click", (event) => {
		const toggle = event.target.closest("[data-dimension]");
		if (!toggle) return;
		const field = toggle.dataset.dimension,
			value = toggle.dataset.value;
		if (enabled[field].has(value)) enabled[field].delete(value);
		else enabled[field].add(value);
		toggle.setAttribute("aria-pressed", enabled[field].has(value));
		renderTree();
		renderFile();
	});
	function setAllFilters(selected) {
		enabled.type = new Set(selected ? Object.keys(types) : []);
		enabled.importance = new Set(selected ? Object.keys(importance) : []);
		renderFilters();
		renderTree();
		renderFile();
	}
	$("select-all-filters").addEventListener("click", () => setAllFilters(true));
	$("deselect-all-filters").addEventListener("click", () => setAllFilters(false));
	$("scenario").addEventListener("change", () => {
		if (comparison.read().type === "working") refresh();
	});
	$("refresh").addEventListener("click", refresh);
	$("collapse").addEventListener("click", () => {
		for (const key of folders.keys()) closed.add(key);
		renderTree();
	});
	$("expand").addEventListener("click", () => {
		closed.clear();
		renderTree();
	});
	function select(path, folder = null, force = false) {
		if (force && selected === path) return;
		signalsOpen = false;
		selected = selected === path && !force ? "" : path;
		selectedFolder = selected ? folder : null;
		expandedContext = false;
		const url = new URL(location.href);
		url.searchParams.delete("file");
		url.searchParams.delete("folder");
		if (selected) url.searchParams.set(folder ? "folder" : "file", selected);
		history.pushState({}, "", url);
		document.dispatchEvent(new Event("fileselected"));
		renderTree();
		renderFile();
		$("diff").scrollTop = 0;
	}
	async function copyPath(path) {
		try {
			if (navigator.clipboard?.writeText) {
				await navigator.clipboard.writeText(path);
			} else {
				// Local-file browsers may not expose the modern clipboard API.
				const previousFocus = document.activeElement;
				const field = document.createElement("textarea");
				field.value = path;
				field.style.cssText = "position:fixed;left:-9999px;top:0";
				document.body.append(field);
				try {
					field.select();
					if (!document.execCommand("copy")) throw new Error("Clipboard unavailable");
				} finally {
					field.remove();
					previousFocus?.focus();
				}
			}
			feedback.show({ id: "clipboard", text: "Path copied." });
		} catch {
			feedback.show({
				id: "clipboard",
				severity: "error",
				text: "Could not copy path. Clipboard access is unavailable.",
			});
		}
	}
	document.addEventListener("keydown", (event) => {
		if (
			event.shiftKey &&
			!event.altKey &&
			!event.ctrlKey &&
			!event.metaKey &&
			(event.code === "Backquote" || (!event.code && (event.key === "~" || event.key === "`")))
		) {
			if (document.querySelector("dialog[open]")) return;
			const tag = event.target?.tagName;
			if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target?.isContentEditable) return;
			const targetPath = selectedFolder
				? selectedFolder.path
				: files().some((entry) => entry.path === selected)
					? selected
					: "";
			if (!targetPath) return;
			event.preventDefault();
			void copyPath(targetPath);
			return;
		}
		const segment = event.target.closest("[data-copy-prefix]");
		if (segment && (event.key === "Enter" || event.key === " ")) {
			event.preventDefault();
			void copyPath(segment.dataset.copyPrefix);
		}
	});
	document.addEventListener("click", (event) => {
		const segment = event.target.closest("[data-copy-prefix]");
		if (segment) {
			const selection = window.getSelection();
			const selectingPath =
				selection &&
				!selection.isCollapsed &&
				selection.rangeCount &&
				selection.getRangeAt(0).intersectsNode(segment.closest(".workspace-file-path"));
			if (!selectingPath) void copyPath(segment.dataset.copyPrefix);
		}
		const toggle = event.target.closest("[data-toggle]");
		if (toggle) {
			const key = toggle.dataset.toggle;
			if (event.ctrlKey) {
				const scope = folders.get(key).path;
				for (const [childKey, node] of folders) {
					if (within(node.path, scope)) closed.delete(childKey);
				}
			} else if (closed.has(key)) closed.delete(key);
			else closed.add(key);
			renderTree();
		}
		const link = event.target.closest("[data-file]");
		if (link) {
			select(link.dataset.file, null, event.ctrlKey);
			if (event.ctrlKey) void copyPath(link.dataset.file);
		}
		const locationRoot = event.target.closest("[data-location-root]");
		if (locationRoot) {
			const root = locationRoot.dataset.locationRoot;
			selectFolder(`folder:${root}`, true);
			if (event.ctrlKey) void copyPath(root);
		}
		const folder = event.target.closest("[data-folder]");
		if (folder) {
			const path = selectFolder(folder.dataset.folder, event.ctrlKey);
			if (event.ctrlKey && path !== undefined) void copyPath(path);
		}
		const signal = event.target.closest("[data-signal-target]");
		if (signal) {
			if (signal.dataset.signalFolder === "true") selectFolder(signal.dataset.signalTarget, true);
			else select(signal.dataset.signalTarget, null, true);
			signalsOpen = true;
			renderFile();
		}
		const reveal = event.target.closest("[data-reveal-signal]");
		if (reveal) revealSignalFile(reveal.dataset.revealSignal);
		const open = event.target.closest("[data-open-signal-file]");
		if (open) {
			select(open.dataset.openSignalFile, null, true);
			signalsOpen = true;
			renderFile();
		}
		if (event.target.closest("[data-clear-selection]")) select(selected);
		const layout = event.target.closest("[data-mode]");
		if (layout) {
			mode = layout.dataset.mode;
			renderFile();
		}
		const mdMode = event.target.closest("[data-md-mode]");
		if (mdMode) {
			mdViewMode = mdMode.dataset.mdMode;
			renderFile();
		}
		const mdLink = event.target.closest("[data-md-link]");
		if (mdLink) {
			event.preventDefault();
			const target = mdLink.dataset.mdLink;
			if (files().some((entry) => entry.path === target)) select(target, null, true);
			else feedback.show({ id: "md-link", text: `Linked file “${target}” is not in this comparison.` });
		}
		if (event.target.id === "context") {
			expandedContext = true;
			renderFile();
		}
		if (event.target.closest("[data-retry-comparison]")) {
			refresh();
			(document.querySelector("[data-retry-comparison]") ?? $("other-views")).focus();
		}
	});
	function restoreSelection() {
		const params = new URL(location.href).searchParams;
		selected = params.get("file") || params.get("folder") || "";
		selectedFolder = null;
		if (params.has("folder")) {
			if (selected.startsWith("folder:")) {
				const path = selected.slice("folder:".length);
				selectedFolder = { path, label: path };
			}
		}
		expandedContext = false;
		signalsOpen = false;
		render();
	}
	addEventListener("popstate", restoreSelection);
	document.addEventListener("comparisonloaded", restoreSelection);
	document.addEventListener("comparisonchange", () => {
		for (const id of ["refresh", "newer-mr", "mr-recovered", "newer-commits"]) feedback.clear(id);
		restoreSelection();
		$("diff").scrollTop = 0;
	});
	const tooltip = document.createElement("div");
	tooltip.className = "breakdown-tooltip";
	tooltip.id = "breakdown-tooltip";
	tooltip.role = "tooltip";
	tooltip.hidden = true;
	document.body.append(tooltip);
	let tooltipTarget;
	function hideTooltip() {
		tooltip.hidden = true;
		tooltipTarget?.removeAttribute("aria-describedby");
		tooltipTarget = null;
	}
	function showTooltip(target) {
		hideTooltip();
		tooltipTarget = target;
		tooltip.innerHTML = target.dataset.tooltip;
		tooltip.hidden = false;
		target.setAttribute("aria-describedby", tooltip.id);
		const rect = target.getBoundingClientRect();
		tooltip.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - tooltip.offsetWidth - 8))}px`;
		tooltip.style.top = `${Math.max(8, Math.min(rect.bottom + 7, innerHeight - tooltip.offsetHeight - 8))}px`;
	}
	document.addEventListener("pointerover", (event) => {
		const target = event.target.closest("[data-tooltip]");
		if (target && target !== tooltipTarget) showTooltip(target);
		else if (!target) hideTooltip();
	});
	document.addEventListener("focusin", (event) => {
		const target = event.target.closest("[data-tooltip]");
		if (target) showTooltip(target);
		else hideTooltip();
	});
	document.addEventListener("focusout", hideTooltip);
	document.addEventListener("scroll", hideTooltip, true);
	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape") hideTooltip();
	});
	document.addEventListener("click", hideTooltip);
	const folderCounters = $("folder-counters");
	function setFolderCounters(visible) {
		document.body.classList.toggle("show-folder-counters", visible);
		folderCounters.setAttribute("aria-pressed", String(visible));
	}
	try {
		setFolderCounters(localStorage.getItem("forge-prototype-folder-counters") === "true");
	} catch {
		// Ordinary folder counters default off when browser storage is unavailable.
	}
	folderCounters.addEventListener("click", () => {
		const visible = folderCounters.getAttribute("aria-pressed") !== "true";
		setFolderCounters(visible);
		try {
			localStorage.setItem("forge-prototype-folder-counters", String(visible));
		} catch {
			// The toggle remains usable without persistence.
		}
	});
	function resizablePane(divider, property, limits) {
		const container = divider.parentElement;
		const key = `forge-prototype-${property}`;
		let preferred;
		try {
			const saved = Number(localStorage.getItem(key));
			if (Number.isFinite(saved) && saved > 0) preferred = saved;
		} catch {
			// Use the default without browser storage.
		}
		function render(width = preferred) {
			const { initial, min, max } = limits(container.clientWidth);
			const bounded = Math.round(Math.max(min, Math.min(max, width ?? initial)));
			divider.setAttribute("aria-valuemin", min);
			divider.setAttribute("aria-valuemax", max);
			divider.setAttribute("aria-valuenow", bounded);
			container.style.setProperty(`--${property}`, `${bounded}px`);
			return bounded;
		}
		function setWidth(width) {
			preferred = width === undefined ? undefined : render(width);
			if (preferred === undefined) render();
			try {
				if (preferred === undefined) localStorage.removeItem(key);
				else localStorage.setItem(key, String(preferred));
			} catch {
				// Resizing remains usable without persistence.
			}
		}
		render();
		new ResizeObserver(() => render()).observe(container);
		let offset;
		divider.addEventListener("pointerdown", (event) => {
			offset = event.clientX - divider.previousElementSibling.offsetWidth;
			divider.setPointerCapture(event.pointerId);
			document.body.classList.add("dragging");
		});
		divider.addEventListener("pointermove", (event) => {
			if (divider.hasPointerCapture(event.pointerId)) setWidth(event.clientX - offset);
		});
		divider.addEventListener("lostpointercapture", () => document.body.classList.remove("dragging"));
		divider.addEventListener("dblclick", () => setWidth());
		divider.addEventListener("keydown", (event) => {
			if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
				event.preventDefault();
				setWidth(divider.previousElementSibling.offsetWidth + (event.key === "ArrowLeft" ? -20 : 20));
			}
		});
	}
	resizablePane($("rail-resize"), "rail-width", (available) => ({
		initial: 244,
		min: 176,
		max: Math.max(176, Math.min(480, available - (available > 1000 ? 760 : 40))),
	}));
	resizablePane($("resize"), "sidebar-width", (available) => {
		const min = Math.min(240, Math.floor(available * 0.55));
		return {
			initial: Math.max(400, available * 0.38),
			min,
			max: Math.max(min, Math.floor(available - 5 - Math.min(360, available * 0.4))),
		};
	});
	document.addEventListener("DOMContentLoaded", restoreSelection);
})();
