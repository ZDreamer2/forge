(() => {
	const $ = (id) => document.getElementById(id);
	const dialog = $("review-dialog");
	const to = $("review-to");
	const message = $("review-message");
	const status = $("review-status");
	let shell, workspace, draft;
	let lines = [];

	function element(tag, className, text) {
		const node = document.createElement(tag);
		node.className = className;
		if (text !== undefined) node.textContent = text;
		return node;
	}
	function button(className, text, action) {
		const node = element("button", className, text);
		node.type = "button";
		node.onclick = action;
		return node;
	}
	function resume(name, state) {
		dialog.close();
		workspace = name;
		state.review ??= { points: [], message: "" };
		draft = state.review;
		draft.target ??= shell.agents()[0]?.id;
		update();
	}
	function update() {
		const points = draft.points.filter((point) => point.text.trim());
		const count = points.length;
		$("review-count").textContent = count || "•";
		$("review-count").hidden = !count && !draft.message.trim();
		const files = new Set(points.map((point) => point.path)).size;
		$("review-summary").textContent =
			`${workspace} · ${count} comment${count === 1 ? "" : "s"} in ${files} file${files === 1 ? "" : "s"}`;
		const blank = count !== draft.points.length;
		$("review-copy").disabled = !count || blank;
		$("review-send").disabled = !count || blank || !to.value;
		status.textContent = blank ? "Fill in or remove empty comments before sending." : "";
		shell.save();
	}
	function source() {
		const active = window.forgeComparison.read();
		if (active.type === "chunk-plan") return `Synthetic ChunkPlan · ${active.path}`;
		if (active.type === "gitlab-mr" || active.moving) return `${active.label} · snapshot ${active.version}`;
		return active.label;
	}
	function locationLabel(point) {
		return point.side === "Base" ? `Before L${point.line}` : `L${point.line}`;
	}
	function matches(point, ref) {
		return (
			point.path === ref.path &&
			point.source === ref.source &&
			point.side === ref.side &&
			point.line === ref.line &&
			point.code === ref.code
		);
	}
	function forget(point) {
		draft.points = draft.points.filter((item) => item !== point);
		update();
	}
	function editor(point) {
		const field = element("textarea", "review-text");
		field.rows = 2;
		field.placeholder = "Add a comment to this review…";
		field.setAttribute("aria-label", `Comment on ${point.path} · ${locationLabel(point)}`);
		field.value = point.text;
		field.oninput = () => {
			point.text = field.value;
			if (!dialog.open) {
				if (!point.text.trim()) return forget(point);
				if (!draft.points.includes(point)) draft.points.push(point);
			}
			update();
		};
		return field;
	}
	function showLine(item, edit = false) {
		const { row, ref, add } = item;
		item.note?.remove();
		let point = draft.points.find((point) => matches(point, ref));
		if (!point && !edit) return;
		point ??= { ...ref, text: "" };
		if (edit) {
			point.editing = true;
			point.mode = ref.mode;
			shell.save();
		}
		const note = element("div", "line-note");
		item.note = note;
		row.after(note);
		if (!point.editing) {
			note.append(button("line-preview", point.text, () => showLine(item, true)));
			return;
		}
		const field = editor(point);
		function finish(remove) {
			point.editing = false;
			if (remove || !point.text.trim()) forget(point);
			else update();
			showLine(item);
			add.focus({ preventScroll: true });
		}
		const actions = element("div", "line-actions");
		actions.append(
			element("span", "", `Draft · ${locationLabel(point)}`),
			button("review-remove", "Remove", () => finish(true)),
			button("line-done", "Done", () => finish(false)),
		);
		field.onkeydown = (event) => {
			if (event.isComposing) return;
			if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
				event.preventDefault();
				finish(false);
			}
		};
		note.append(field, actions);
		if (edit) field.focus();
	}
	function annotate(mode) {
		lines = [];
		const query = new URLSearchParams(location.search);
		const path = query.get("file");
		if (!path) return;
		query.delete("workspace");
		const context = { path, source: source(), query: query.toString(), mode };
		for (const row of $("diff").querySelectorAll("[data-review-line]")) {
			const ref = {
				...context,
				side: row.dataset.reviewSide,
				line: Number(row.dataset.reviewLine),
				code: row.querySelector(".code").textContent,
			};
			const add = button("line-add", "+", () => showLine(item, true));
			add.title = `Comment on ${locationLabel(ref)}`;
			add.setAttribute("aria-label", add.title);
			row.append(add);
			const item = { row, ref, add };
			lines.push(item);
			showLine(item);
		}
	}
	function jump(point) {
		dialog.close();
		shell.navigate(point.query);
		document.querySelector(`[data-mode="${point.mode}"]`)?.click();
		if (point.mode === "view") document.querySelector('[data-md-mode="raw"]')?.click();
		const item = lines.find(({ ref }) => matches(point, ref));
		if (!item) {
			window.forgeFeedback.show({
				id: "review-line",
				severity: "warning",
				text: "Original line unavailable. The review still contains the quoted text.",
			});
			return;
		}
		item.row.scrollIntoView({ block: "center" });
		item.note?.querySelector("textarea, button")?.focus({ preventScroll: true });
	}
	function grouped() {
		const groups = new Map();
		for (const point of draft.points) {
			const key = JSON.stringify([point.source, point.path]);
			if (!groups.has(key)) groups.set(key, []);
			groups.get(key).push(point);
		}
		return [...groups.values()];
	}
	function renderPoints() {
		const list = $("review-points");
		list.replaceChildren();
		if (!draft.points.length) {
			list.append(
				element(
					"p",
					"review-empty",
					"Use + beside a line number to add a comment. Collect comments across files, then send them together.",
				),
			);
		}
		for (const group of grouped()) {
			const section = element("section", "review-file");
			section.append(element("div", "review-source", group[0].source), element("strong", "review-path", group[0].path));
			for (const point of group) {
				const cite = button("review-cite", locationLabel(point), () => jump(point));
				cite.title = "Go to line";
				const quote = element("code", "", point.code || "(blank line)");
				quote.title = point.code;
				const remove = button("review-remove", "Remove", () => {
					forget(point);
					renderPoints();
				});
				const anchor = element("div", "review-anchor");
				anchor.append(cite, quote, remove);
				section.append(anchor, editor(point));
			}
			list.append(section);
		}
	}
	$("review-draft").onclick = () => {
		message.value = draft.message;
		const agents = shell.agents();
		to.replaceChildren(
			...agents.map((agent) => new Option(`${agent.name} · ${agent.kind} · ${agent.state}`, agent.id)),
		);
		if (!agents.some((agent) => agent.id === draft.target)) {
			to.prepend(new Option(agents.length ? "Choose a recipient" : "No local agents", ""));
			to.value = "";
		} else to.value = draft.target;
		to.disabled = !agents.length;
		renderPoints();
		update();
		const originalLines = lines;
		const originalDraft = draft;
		dialog.onclose = () => {
			// Close fires after navigation. Never replace the freshly focused citation or a different workspace's notes.
			if (draft !== originalDraft) return;
			draft.points = draft.points.filter((point) => point.text.trim());
			update();
			if (lines === originalLines) for (const item of lines) showLine(item);
		};
		dialog.showModal();
		$("review-body").scrollTop = 0;
	};
	window.addEventListener("popstate", () => dialog.close());
	message.oninput = () => {
		draft.message = message.value;
		update();
	};
	to.onchange = () => {
		draft.target = to.value;
		update();
	};
	function packet() {
		const parts = [`Review · ${workspace}`];
		if (draft.message.trim()) parts.push(draft.message.trim());
		let number = 0;
		for (const group of grouped()) {
			for (const point of group) {
				const cite =
					point.side === "Base"
						? `${point.path} (${locationLabel(point)} · ${point.source})`
						: `${point.path}:${point.line} (${point.source})`;
				parts.push(`${++number}. ${cite}\n> ${point.code}\n${point.text.trim()}`);
			}
		}
		return parts.join("\n\n");
	}
	$("review-copy").onclick = async () => {
		try {
			await navigator.clipboard.writeText(packet());
			status.textContent = "Review copied. Draft kept.";
		} catch {
			status.textContent = "Clipboard unavailable. Draft kept.";
		}
	};
	$("review-send").onclick = () => {
		const agent = shell.agents().find((agent) => agent.id === draft.target);
		if (!agent || agent.state === "Needs input") {
			status.textContent = agent
				? "Resolve the prompt in Herdr before sending. Draft kept."
				: "Recipient unavailable. Choose another agent.";
			return;
		}
		shell.submit(agent, packet());
		draft.points = [];
		draft.message = "";
		update();
		dialog.close();
	};
	window.forgeReview = {
		connect: (host) => {
			shell = host;
		},
		resume,
		annotate,
	};
})();
