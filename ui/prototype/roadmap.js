(() => {
	function showErrors(content, markdown, errors) {
		const messages = document.createElement("section");
		messages.className = "roadmap-errors";
		messages.innerHTML = "<h2>Invalid IssueRoadmap.md</h2>";
		for (const { line, message } of errors) {
			const item = markdown.querySelector(`[data-md-line="${line}"]`);
			const diagnostic = document.createElement(item ? "button" : "div");
			diagnostic.innerHTML = `<strong>Line ${line}</strong>`;
			diagnostic.append(message);
			if (item) {
				item.className = "invalid-line";
				item.tabIndex = -1;
				diagnostic.onclick = () => {
					item.focus();
					item.scrollIntoView({ block: "nearest" });
				};
			}
			messages.append(diagnostic);
		}
		content.prepend(messages);
	}

	function renderSchema(result, path) {
		const inline = (text) => window.forgeInlineMarkdown(text, path, false);
		function renderNode(node) {
			if (node.kind === "group") {
				return `<section class="roadmap-group">
					<h2>${inline(node.title)}</h2>
					<div class="roadmap-children">${node.children.map(renderNode).join("")}</div>
				</section>`;
			}
			const done = node.status === "done";
			const status = done ? "Done" : "Planned";
			const number = String(node.number).padStart(2, "0");
			const title = `<span class="roadmap-status" role="img" title="${status}" aria-label="${status}">${done ? "✓" : "○"}</span>
				<span class="roadmap-number" title="Chunk ${node.number}">${number}</span>
				<span class="roadmap-title">${inline(node.title)}</span>`;
			const row = `roadmap-chunk ${node.status}`;
			if (!node.notes.length) return `<div class="${row}">${title}</div>`;
			return `<details class="chunk-details"><summary class="${row}">${title}</summary>
				<ul>${node.notes.map((note) => `<li>${inline(note)}</li>`).join("")}</ul></details>`;
		}
		const note = result.note ? `<p>${inline(result.note)}</p>` : "";
		return note + result.children.map(renderNode).join("");
	}

	window.renderRoadmap = (content, toolbar, result, path) => {
		content.setAttribute("aria-label", "Chunk roadmap");
		const markdown = document.createElement("div");
		markdown.className = "roadmap-markdown markdown-body";
		markdown.innerHTML = window.forgeMarkdown(result.content, path);
		content.append(markdown);
		if (result.status === "invalid") {
			showErrors(content, markdown, result.errors);
			return;
		}
		const schema = document.createElement("div");
		schema.className = "roadmap markdown-body";
		schema.innerHTML = renderSchema(result, path);
		content.prepend(schema);
		const modes = document.createElement("div");
		modes.className = "segments";
		modes.setAttribute("role", "group");
		modes.setAttribute("aria-label", "Roadmap view");
		toolbar.append(modes);
		for (const [label, view] of [
			["Schema", schema],
			["Markdown", markdown],
		]) {
			const mode = document.createElement("button");
			mode.textContent = label;
			mode.onclick = () => {
				schema.hidden = view !== schema;
				markdown.hidden = view !== markdown;
				for (const button of modes.children) {
					button.classList.toggle("active", button === mode);
					button.setAttribute("aria-pressed", String(button === mode));
				}
			};
			modes.append(mode);
		}
		modes.firstElementChild.click();
	};
})();
