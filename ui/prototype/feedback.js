(() => {
	const stack = document.getElementById("messages");
	const messages = new Map();
	function clear(id) {
		messages.get(id)?.remove();
	}
	function show({ id, text, severity = "info", timeout = undefined, action }) {
		const previous = messages.get(id);
		if (previous?.text === text && previous.severity === severity) return;
		clear(id);
		const card = document.createElement("div");
		card.className = `message message-${severity}`;
		card.dataset.message = id;
		const body = document.createElement("div");
		const label = document.createElement("strong");
		label.textContent = { info: "Info", warning: "Warning", error: "Error" }[severity];
		const detail = document.createElement("p");
		detail.textContent = text;
		body.append(label, detail);
		if (action) {
			const button = document.createElement("button");
			button.type = "button";
			button.className = "secondary-action";
			button.textContent = action.label;
			button.addEventListener("click", action.run);
			body.append(button);
		}
		const dismiss = document.createElement("button");
		dismiss.className = "icon-button";
		dismiss.type = "button";
		dismiss.textContent = "×";
		dismiss.setAttribute("aria-label", `Dismiss ${severity}: ${text}`);
		card.append(body, dismiss);
		let timer, started;
		let remaining =
			timeout === undefined ? (action || severity === "error" ? null : severity === "warning" ? 6000 : 3000) : timeout;
		function remove() {
			clearTimeout(timer);
			card.remove();
			messages.delete(id);
		}
		function pause() {
			if (timer === undefined) return;
			clearTimeout(timer);
			timer = undefined;
			remaining -= performance.now() - started;
		}
		function resume() {
			if (remaining === null || timer !== undefined || card.matches(":hover, :focus-within")) return;
			started = performance.now();
			timer = setTimeout(remove, Math.max(0, remaining));
		}
		dismiss.addEventListener("click", remove);
		card.addEventListener("mouseenter", pause);
		card.addEventListener("mouseleave", resume);
		card.addEventListener("focusin", pause);
		card.addEventListener("focusout", () => queueMicrotask(resume));
		messages.set(id, { text, severity, remove });
		stack.append(card);
		const live = document.getElementById(severity === "error" ? "message-alert" : "message-status");
		live.textContent = "";
		requestAnimationFrame(() => {
			if (card.isConnected) live.textContent = `${label.textContent}: ${text}`;
		});
		resume();
	}
	window.forgeFeedback = { show, clear };
})();
