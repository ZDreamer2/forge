(() => {
	const $ = (id) => document.getElementById(id);
	const names = ["bico", "bico2", "bico3", "bico4", "bico5"];
	const current = "bico";
	const mixed = $("mixed-availability");
	const exampleStatus = { bico3: "unavailable", bico5: "unknown" };
	const issue = $("current-issue");
	const issueTrigger = $("issue-trigger");
	const issueDialog = $("issue-dialog");
	const issueError = $("issue-switch-error");
	const issueRetry = $("issue-retry");
	const directory = "plans/ZDreamer/";
	const choices = ["30510-TenderReview", "30476-SeriyaDorabotok2Po", "30419-WorkspaceNotes"].map(
		(name) => `${directory}${name}`,
	);
	const defaultIssue = issue.textContent;
	const issueExamples = {
		selected: defaultIssue,
		long: "/workspaces/shared/development/plans/Team/30476-A-very-long-issue-directory-name-for-header-overflow",
		none: "",
		unavailable: "",
		stale: defaultIssue,
	};
	let issuePath = defaultIssue;
	let pendingScenario = false;
	let failedPath;

	function showIssue(path, state = "selected") {
		issuePath = path;
		const text = state === "unavailable" ? "Current issue unavailable" : path || "No current issue";
		const label = `${text}${state === "stale" ? " (stale)" : ""}`;
		issue.textContent = label;
		issue.dataset.state = state;
		issueTrigger.dataset.state = state;
		issueTrigger.title = state === "stale" ? `${label} · Could not refresh current issue. Use Refresh to retry.` : text;
		issueTrigger.setAttribute("aria-label", `Switch current issue: ${label}`);
	}
	function chooseIssue(path) {
		if ($("fail-issue-save").checked) {
			$("fail-issue-save").checked = false;
			failedPath = path;
			issueError.textContent = `Could not switch to ${path.slice(directory.length)}. The current issue did not change.`;
			issueRetry.hidden = false;
			return;
		}
		showIssue(path);
		try {
			sessionStorage.setItem("forge-prototype-issue", path);
		} catch {
			// The fixture remains usable without browser storage.
		}
		issueDialog.close();
	}
	try {
		const saved = sessionStorage.getItem("forge-prototype-issue");
		if (choices.includes(saved)) showIssue(saved);
	} catch {
		// No saved fixture selection is required.
	}
	$("issue-scenario").addEventListener("change", () => {
		pendingScenario = true;
	});
	$("refresh").addEventListener("click", () => {
		if (!pendingScenario) return;
		pendingScenario = false;
		const state = $("issue-scenario").value;
		showIssue(issueExamples[state], state);
	});
	issueTrigger.addEventListener("click", () => {
		issueError.textContent = "";
		issueRetry.hidden = true;
		const list = $("issue-choices");
		list.replaceChildren(
			...choices.map((path) => {
				const row = document.createElement("li");
				const button = document.createElement("button");
				button.type = "button";
				button.textContent = path.slice(directory.length);
				button.title = path;
				if (path === issuePath) {
					button.setAttribute("aria-current", "true");
					button.disabled = true;
					const badge = document.createElement("small");
					badge.textContent = "Current";
					button.append(badge);
				}
				button.addEventListener("click", () => chooseIssue(path));
				row.append(button);
				return row;
			}),
		);
		issueDialog.showModal();
		list.querySelector("button:not(:disabled)").focus();
	});
	issueRetry.addEventListener("click", () => chooseIssue(failedPath));
	const nav = document.getElementById("server-switcher");
	const strip = document.getElementById("server-strip");
	const overflow = document.getElementById("server-overflow");
	const list = document.getElementById("server-list");
	const statusLabel = (server) =>
		server.status === "unknown"
			? "Availability unknown"
			: `${server.status === "reachable" ? "Reachable" : "Unavailable"}${server.stale ? " · stale observation" : ""}`;

	function destination(server, inMenu) {
		const button = document.createElement("button");
		button.type = "button";
		button.className = `server-destination${inMenu ? " server-menu-item" : ""}`;
		button.dataset.server = server.name;
		button.setAttribute(
			"aria-label",
			`${server.name}, ${statusLabel(server)}${server.name === current ? ", current workspace" : ""}`,
		);
		if (server.name === current) button.setAttribute("aria-current", "page");
		const dot = document.createElement("span");
		dot.className = `availability-dot availability-${server.status}${server.stale ? " availability-stale" : ""}`;
		dot.setAttribute("aria-hidden", "true");
		const name = document.createElement("span");
		name.textContent = server.name;
		button.append(dot, name);
		if (inMenu) {
			const status = document.createElement("span");
			status.className = "server-status";
			status.textContent = statusLabel(server);
			button.append(status);
		}
		button.addEventListener("click", () => {
			overflow.open = false;
			window.forgeFeedback.show({
				id: "workspace-navigation",
				text:
					server.name === current
						? `${current} is the current workspace.`
						: `Would navigate to ${server.name} in this tab. This prototype keeps ${current} open.`,
			});
			if (inMenu) overflow.querySelector("summary").focus();
		});
		return button;
	}
	function renderDestinations() {
		const servers = names.map((name) => ({
			name,
			status: (mixed.checked && exampleStatus[name]) || "reachable",
			stale: mixed.checked && name === "bico4",
		}));
		strip.replaceChildren(...servers.map((server) => destination(server, false)));
		list.replaceChildren(...servers.map((server) => destination(server, true)));
		fitStrip();
	}
	mixed.addEventListener("change", renderDestinations);

	function fitStrip() {
		const buttons = [...strip.children];
		for (const button of buttons) button.hidden = false;
		overflow.hidden = false;
		const gap = Number.parseFloat(getComputedStyle(nav).columnGap) || 0;
		const widths = buttons.map((button) => button.getBoundingClientRect().width);
		const total = widths.reduce((sum, width) => sum + width, 0) + gap * (buttons.length - 1);
		if (total <= nav.clientWidth) {
			overflow.hidden = true;
			overflow.open = false;
			return;
		}
		const available = nav.clientWidth - overflow.getBoundingClientRect().width - gap;
		let used = 0;
		let hidden = false;
		buttons.forEach((button, index) => {
			const next = used + (index ? gap : 0) + widths[index];
			hidden ||= next > available;
			button.hidden = hidden;
			if (!hidden) used = next;
		});
		overflow.classList.toggle(
			"contains-current",
			buttons.some((button) => button.hidden && button.dataset.server === current),
		);
	}
	function positionMenu() {
		if (!overflow.open) return;
		const menu = overflow.querySelector(".server-menu");
		const rect = overflow.getBoundingClientRect();
		menu.style.left = `${Math.max(8, Math.min(rect.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8))}px`;
		menu.style.top = `${rect.bottom + 8}px`;
	}
	overflow.addEventListener("toggle", positionMenu);
	new ResizeObserver(() => {
		fitStrip();
		positionMenu();
	}).observe(nav);
	renderDestinations();
	document.addEventListener("click", (event) => {
		if (!overflow.contains(event.target)) overflow.open = false;
	});
	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape" && overflow.open) {
			overflow.open = false;
			overflow.querySelector("summary").focus();
		}
	});
})();
