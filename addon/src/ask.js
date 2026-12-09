/* global Zotero, Z2OAskCore, Z2OCore, IOUtils, PathUtils, ChromeUtils, Services, Components, setTimeout, clearTimeout */

var { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");

/**
 * "Ask Claude": asking Claude about the paper, from
 *   - in the PDF reader, a dock under the right pane, so it stays in view next to the notes;
 *   - in the library, a section of the item pane.
 * Each question runs the user's local Claude Code (`claude -p`), so it uses their own Claude
 * login. One conversation per PDF, saved until the user deletes it.
 *
 * When a PDF is opened for a paper not summarized yet, Claude summarizes it along the note
 * template and the summary goes into the paper's Pass 2 note (see summarize()).
 *
 * Zotero has no API for adding to the reader's right pane outside the item pane, so the dock
 * is put under #zotero-context-pane-deck. If that isn't there (a later Zotero), there is no
 * dock and the item pane section shows in the reader too.
 */
Z2OAsk = {
	PANE_ID: "ask-claude",
	HTML: "http://www.w3.org/1999/xhtml",
	SVG: "http://www.w3.org/2000/svg",
	RENDER_DELAY: 60,
	DOCK_ID: "z2o-ask-dock",
	DOCK_MIN: 140,
	// Room kept for the notes or item pane above the dock
	PANE_MIN: 200,
	// After a PDF tab opens, wait for Zotero (and Better Notes) to settle before summarizing
	AUTO_DELAY: 6000,

	plugin: null,
	_paneKey: null,
	_tabObserverID: null,
	// attachment ID → { sessionID, started, source, pdf, editNotes, model, messages, proc, busy, stopped }
	_chats: new Map(),
	_bodies: new Set(),
	_renderTimers: new Map(),
	_autoTimers: new Map(),
	// Papers whose automatic summary was started this session (it runs once)
	_autoTried: new Set(),
	_autoQueue: Promise.resolve(),
	_lastModel: null,
	// attachment ID → Promise of loading its saved conversation
	_loading: new Map(),

	register(plugin) {
		this.plugin = plugin;
		let icon = plugin.rootURI + "icons/ask.svg";
		let darkIcon = plugin.rootURI + "icons/ask-dark.svg";
		this._paneKey = Zotero.ItemPaneManager.registerSection({
			paneID: this.PANE_ID,
			pluginID: plugin.id,
			header: { l10nID: "z2o-ask-header", icon, darkIcon },
			sidenav: { l10nID: "z2o-ask-sidenav", icon, darkIcon },
			onInit: ({ body }) => this._initBody(body),
			onDestroy: ({ body }) => this._bodies.delete(body),
			onItemChange: ({ doc, item, tabType, setEnabled }) => {
				// In the reader the dock does this
				setEnabled(this._hasPDF(item) && !(tabType == "reader" && doc.getElementById(this.DOCK_ID)));
				return true;
			},
			onRender: () => {},
			onAsyncRender: ({ body, item, tabType }) => this._show(body, item, tabType),
		});
		this._tabObserverID = Zotero.Notifier.registerObserver({
			notify: (event) => {
				if (!["select", "load", "close"].includes(event)) return;
				for (let win of Zotero.getMainWindows()) {
					this._followTab(win);
					if (event != "close") this._scheduleAutoSummary(win);
				}
			},
		}, ["tab"], "z2o-ask");
		for (let win of Zotero.getMainWindows()) this.addToWindow(win);
	},

	unregister() {
		for (let chat of this._chats.values()) this._kill(chat);
		this._chats.clear();
		for (let timer of [...this._renderTimers.values(), ...this._autoTimers.values()]) clearTimeout(timer);
		this._renderTimers.clear();
		this._autoTimers.clear();
		this._loading.clear();
		if (this._tabObserverID) Zotero.Notifier.unregisterObserver(this._tabObserverID);
		this._tabObserverID = null;
		for (let win of Zotero.getMainWindows()) this.removeFromWindow(win);
		if (this._paneKey) Zotero.ItemPaneManager.unregisterSection(this._paneKey);
		this._paneKey = null;
		this._bodies.clear();
	},

	t(id, args) {
		return this.plugin.t(id, args);
	},

	// ------------------------------------------------------------ dock under the reader's right pane

	addToWindow(win) {
		if (!this.plugin) return;
		let doc = win.document;
		let inner = doc.getElementById("zotero-context-pane-inner");
		let deck = doc.getElementById("zotero-context-pane-deck");
		if (doc.getElementById(this.DOCK_ID)) return;
		if (!inner || deck?.parentElement != inner) {
			this.plugin.debug("The reader's right pane isn't laid out as expected; Ask Claude stays in the item pane");
			return;
		}

		let dock = this._el(doc, "div");
		dock.id = this.DOCK_ID;
		let handle = this._el(doc, "div", "z2o-dock-handle");
		let header = this._el(doc, "div", "z2o-dock-header");
		let arrow = this._icon(doc, "chevron");
		arrow.classList.add("z2o-dock-arrow");
		header.append(arrow, this._icon(doc, "sparkle"), this._el(doc, "span", "z2o-dock-title", this.t("ask-dock-title")));
		let body = this._el(doc, "div", "z2o-dock-body");
		dock.append(this._el(doc, "style", null, this._dockCSS()), handle, header, body);
		// Under the item/notes deck, inside the pane (which Zotero keeps at full height)
		deck.after(dock);

		let setCollapsed = (collapsed) => {
			dock.toggleAttribute("collapsed", collapsed);
			dock.style.height = collapsed ? "" : `${this._dockHeight(win)}px`;
		};
		setCollapsed(!!this.plugin.getPref("askDockCollapsed"));
		header.addEventListener("click", () => {
			let collapsed = !dock.hasAttribute("collapsed");
			Zotero.Prefs.set(this.plugin.PREF_PREFIX + "askDockCollapsed", collapsed, true);
			setCollapsed(collapsed);
		});
		handle.addEventListener("mousedown", event => this._dragDock(win, dock, event));

		this._initBody(body);
		this._followTab(win);
		// A PDF tab restored at startup was opened before this listened to tab events
		this._scheduleAutoSummary(win);
		this.plugin.debug("Added the Ask Claude dock");
	},

	removeFromWindow(win) {
		let dock = win.document.getElementById(this.DOCK_ID);
		if (!dock) return;
		this._bodies.delete(dock.querySelector(".z2o-dock-body"));
		dock.remove();
	},

	_dockHeight(win) {
		let h = Number(this.plugin.getPref("askDockHeight")) || 320;
		let room = win.document.getElementById(this.DOCK_ID)?.parentElement?.clientHeight;
		return room ? Math.max(this.DOCK_MIN, Math.min(h, room - this.PANE_MIN)) : h;
	},

	_dragDock(win, dock, event) {
		if (dock.hasAttribute("collapsed")) return;
		event.preventDefault();
		let startY = event.clientY;
		let startH = dock.getBoundingClientRect().height;
		let room = dock.parentElement.clientHeight;
		dock.setAttribute("dragging", "true");
		let move = (e) => {
			let h = Math.max(this.DOCK_MIN, Math.min(startH + startY - e.clientY, room - this.PANE_MIN));
			dock.style.height = `${Math.round(h)}px`;
		};
		let up = () => {
			win.removeEventListener("mousemove", move, true);
			win.removeEventListener("mouseup", up, true);
			dock.removeAttribute("dragging");
			Zotero.Prefs.set(this.plugin.PREF_PREFIX + "askDockHeight", Math.round(dock.getBoundingClientRect().height), true);
		};
		win.addEventListener("mousemove", move, true);
		win.addEventListener("mouseup", up, true);
	},

	_selectedPDF(win) {
		let tabs = win.Zotero_Tabs;
		let tab = tabs?._getTab(tabs.selectedID)?.tab;
		let att = /^reader/.test(tab?.type || "") ? Zotero.Items.get(tab.data?.itemID) : null;
		return att?.isPDFAttachment() ? att : null;
	},

	/**
	 * Point the dock at the PDF of the selected reader tab
	 */
	_followTab(win) {
		let body = win.document.getElementById(this.DOCK_ID)?.querySelector(".z2o-dock-body");
		if (!body) return;
		let attID = this._selectedPDF(win)?.id ?? null;
		body._z2oAttachmentID = attID;
		this._render(body);
		this._ensureLoaded(attID).then((loaded) => {
			if (loaded && body._z2oAttachmentID == attID) this._render(body);
		});
		let dock = body.parentElement;
		if (!dock.hasAttribute("collapsed") && dock.parentElement.clientHeight) {
			dock.style.height = `${this._dockHeight(win)}px`;
		}
	},

	_dockCSS() {
		return `
			#zotero-context-pane-deck { position: relative; min-height: 0; }
			#zotero-context-pane.stacked #zotero-context-pane-inner[collapsed="true"] #z2o-ask-dock { display: none; }
			#z2o-ask-dock { display: flex; flex-direction: column; flex-shrink: 0; min-height: 0; position: relative;
				pointer-events: auto; font: message-box; background: var(--material-sidepane);
				border-top: 1px solid var(--fill-quinary, rgba(128, 128, 128, 0.25)); }
			#z2o-ask-dock[hidden] { display: none; }
			.z2o-dock-handle { position: absolute; top: -4px; left: 0; right: 0; height: 8px; cursor: ns-resize; z-index: 2; }
			.z2o-dock-handle::after { content: ""; position: absolute; left: 50%; top: 3px; width: 32px; height: 3px;
				margin-left: -16px; border-radius: 2px; background: var(--fill-tertiary, rgba(128, 128, 128, 0.4));
				opacity: 0; transition: opacity 0.15s; }
			.z2o-dock-handle:hover::after, #z2o-ask-dock[dragging] .z2o-dock-handle::after { opacity: 1; }
			#z2o-ask-dock[collapsed] .z2o-dock-handle { display: none; }
			.z2o-dock-header { display: flex; gap: 6px; align-items: center; padding: 8px 12px 6px;
				font-weight: 600; cursor: pointer; user-select: none; flex-shrink: 0; }
			.z2o-dock-header svg { width: 14px; height: 14px; flex-shrink: 0; }
			.z2o-dock-header .z2o-icon-sparkle { color: var(--color-accent, #4072e5); }
			.z2o-dock-arrow { opacity: 0.6; transition: transform 0.15s; }
			#z2o-ask-dock[collapsed] .z2o-dock-arrow { transform: rotate(-90deg); }
			.z2o-dock-body { flex: 1; min-height: 0; padding: 0 12px 10px; display: flex; flex-direction: column; }
			#z2o-ask-dock[collapsed] .z2o-dock-body { display: none; }
			#z2o-ask-dock .z2o-ask { flex: 1; min-height: 0; }
			#z2o-ask-dock .z2o-log { flex: 1; min-height: 0; max-height: none; }`;
	},

	// ------------------------------------------------------------ pane

	/**
	 * Builds the chat UI in `body` (the dock's, or the item pane section's)
	 */
	_initBody(body) {
		this._bodies.add(body);
		let doc = body.ownerDocument;
		let root = this._el(doc, "div", "z2o-ask");
		let style = this._el(doc, "style", null, this._css());

		let toolbar = this._el(doc, "div", "z2o-toolbar");
		let model = this._el(doc, "span", "z2o-model");
		let summary = this._button(doc, "z2o-ghost z2o-summary", "sparkle", this.t("ask-summary-button"));
		summary.title = this.t("ask-summary-tooltip");
		let reset = this._button(doc, "z2o-ghost z2o-delete", "trash", this.t("ask-delete"));
		reset.title = this.t("ask-delete-tooltip");
		toolbar.append(model, this._el(doc, "span", "z2o-spacer"), summary, reset);

		let log = this._el(doc, "div", "z2o-log");
		let composer = this._el(doc, "div", "z2o-composer");
		let input = this._el(doc, "textarea", "z2o-input");
		input.rows = 1;
		input.placeholder = this.t("ask-input-placeholder");
		let send = this._button(doc, "z2o-round z2o-send", "send");
		send.title = this.t("ask-send");
		let stop = this._button(doc, "z2o-round z2o-stop", "stop");
		stop.title = this.t("ask-stop");
		stop.hidden = true;
		composer.append(input, stop, send);

		root.append(style, toolbar, log, composer);
		body.replaceChildren(root);

		send.addEventListener("click", () => this.ask(body));
		stop.addEventListener("click", () => this.stop(body._z2oAttachmentID));
		reset.addEventListener("click", () => this.deleteChat(body._z2oAttachmentID, body.ownerGlobal));
		summary.addEventListener("click", () => this.summarize(body._z2oAttachmentID, { auto: false }));
		this._makeCopyable(log);
		input.addEventListener("input", () => this._autosize(input));
		input.addEventListener("keydown", (event) => {
			// Enter asks, Shift+Enter is a new line; Enter that finishes Korean input composition is not
			if (event.key == "Enter" && !event.shiftKey && !event.isComposing) {
				event.preventDefault();
				this.ask(body);
			}
		});
	},

	/**
	 * Lets text dragged in the conversation be copied. Clicking a plain div doesn't move focus, so in a
	 * reader tab Ctrl+C went to the PDF view (whose selection is empty): the log takes focus instead,
	 * and a right click offers Copy
	 */
	_makeCopyable(log) {
		let doc = log.ownerDocument;
		log.tabIndex = -1;
		log.addEventListener("contextmenu", (event) => {
			let win = doc.defaultView;
			let sel = win.getSelection();
			if (sel.isCollapsed || !log.contains(sel.anchorNode) || !sel.toString().trim()) return;
			event.preventDefault();
			let popup = doc.createXULElement("menupopup");
			let item = doc.createXULElement("menuitem");
			item.setAttribute("label", this.t("ask-copy"));
			item.addEventListener("command", () => {
				log.focus({ preventScroll: true });
				win.goDoCommand("cmd_copy");
			});
			popup.append(item);
			popup.addEventListener("popuphidden", () => popup.remove());
			log.parentElement.append(popup);
			popup.openPopupAtScreen(event.screenX, event.screenY, true);
		});
	},

	_autosize(input) {
		input.style.height = "auto";
		input.style.height = `${Math.min(input.scrollHeight, 140)}px`;
	},

	_css() {
		// This goes into XHTML as text: no ">" or "&"
		return `
			.z2o-ask { display: flex; flex-direction: column; gap: 8px; user-select: text; --z2o-accent: var(--color-accent, #4072e5);
				--z2o-line: var(--fill-quinary, rgba(128, 128, 128, 0.22)); --z2o-soft: var(--fill-senary, rgba(128, 128, 128, 0.08));
				--z2o-muted: var(--fill-secondary, rgba(128, 128, 128, 0.95)); }
			.z2o-toolbar { display: flex; align-items: center; gap: 4px; min-height: 24px; }
			.z2o-spacer { flex: 1; }
			.z2o-model { font-size: 0.85em; color: var(--z2o-muted); padding: 1px 7px; border-radius: 10px; border: 1px solid var(--z2o-line); }
			.z2o-model:empty { display: none; }
			.z2o-ask button { font: inherit; color: inherit; cursor: pointer; margin: 0; }
			.z2o-ask button:disabled { cursor: default; opacity: 0.4; }
			.z2o-ask svg { width: 14px; height: 14px; flex-shrink: 0; }
			.z2o-ghost { display: inline-flex; align-items: center; gap: 4px; padding: 3px 7px; border: 0; border-radius: 6px;
				background: transparent; color: var(--z2o-muted); font-size: 0.92em; }
			.z2o-ghost:hover:not(:disabled) { background: var(--z2o-soft); color: inherit; }
			.z2o-summary svg { color: var(--z2o-accent); }

			.z2o-log { display: flex; flex-direction: column; gap: 14px; max-height: 60vh; overflow-y: auto; padding: 2px 2px 4px; outline: none; }
			.z2o-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px;
				flex: 1; padding: 14px 6px; text-align: center; color: var(--z2o-muted); }
			.z2o-empty-icon svg { width: 22px; height: 22px; color: var(--z2o-accent); opacity: 0.8; }
			.z2o-chips { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px; }
			.z2o-chip { padding: 4px 10px; border-radius: 14px; border: 1px solid var(--z2o-line); background: transparent; font-size: 0.92em; }
			.z2o-chip:hover { border-color: var(--z2o-accent); color: var(--z2o-accent); }

			.z2o-q { align-self: flex-end; max-width: 88%; padding: 6px 10px; border-radius: 12px 12px 4px 12px; white-space: pre-wrap;
				background: color-mix(in srgb, var(--z2o-accent) 14%, transparent); overflow-wrap: anywhere; }
			.z2o-q.z2o-q-summary { display: inline-flex; align-items: center; gap: 5px; font-size: 0.92em; }
			.z2o-a { display: flex; flex-direction: column; gap: 6px; }
			.z2o-who { display: flex; align-items: center; gap: 5px; font-size: 0.85em; font-weight: 600; color: var(--z2o-muted); }
			.z2o-who svg { width: 12px; height: 12px; color: var(--z2o-accent); }
			.z2o-md { line-height: 1.5; overflow-wrap: anywhere; }
			.z2o-md p, .z2o-md ul, .z2o-md ol, .z2o-md pre, .z2o-md blockquote, .z2o-md table { margin: 0 0 7px 0; }
			.z2o-md :last-child { margin-bottom: 0; }
			.z2o-md ul, .z2o-md ol { padding-inline-start: 18px; }
			.z2o-md li { margin: 2px 0; }
			.z2o-md h3, .z2o-md h4, .z2o-md h5, .z2o-md h6 { font-size: 1em; margin: 10px 0 4px 0; }
			.z2o-md pre { white-space: pre-wrap; padding: 6px 8px; border-radius: 6px; background: var(--z2o-soft); }
			.z2o-md code { font-family: ui-monospace, monospace; font-size: 0.92em; padding: 0 3px; border-radius: 3px; background: var(--z2o-soft); }
			.z2o-md pre code { padding: 0; background: none; }
			.z2o-md blockquote { padding-inline-start: 9px; border-inline-start: 3px solid var(--z2o-line); color: var(--z2o-muted); }
			.z2o-md table { border-collapse: collapse; font-size: 0.95em; }
			.z2o-md td, .z2o-md th { border: 1px solid var(--z2o-line); padding: 3px 6px; vertical-align: top; text-align: start; }
			.z2o-md th { background: var(--z2o-soft); }
			.z2o-md a { color: var(--z2o-accent); cursor: pointer; text-decoration: underline; }
			.z2o-md hr { border: 0; border-top: 1px solid var(--z2o-line); }

			.z2o-pending { display: flex; align-items: center; gap: 8px; color: var(--z2o-muted); font-size: 0.92em; }
			.z2o-dots { display: inline-flex; gap: 3px; }
			.z2o-dots span { width: 5px; height: 5px; border-radius: 50%; background: var(--z2o-accent); animation: z2o-pulse 1.2s infinite ease-in-out; }
			.z2o-dots span:nth-child(2) { animation-delay: 0.15s; }
			.z2o-dots span:nth-child(3) { animation-delay: 0.3s; }
			@keyframes z2o-pulse { 0%, 80%, 100% { opacity: 0.2; transform: scale(0.8); } 40% { opacity: 1; transform: scale(1); } }

			.z2o-card { border: 1px solid var(--z2o-line); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 5px; }
			.z2o-card-title { display: flex; align-items: center; gap: 5px; font-weight: 600; }
			.z2o-card-title svg { color: var(--z2o-accent); }
			.z2o-card ul { margin: 0; padding-inline-start: 18px; color: var(--z2o-muted); }
			.z2o-error { border-radius: 8px; padding: 7px 10px; white-space: pre-wrap; overflow-wrap: anywhere;
				color: var(--accent-red, #d70022); background: color-mix(in srgb, var(--accent-red, #d70022) 9%, transparent); }
			.z2o-info { font-size: 0.9em; color: var(--z2o-muted); }
			.z2o-actions { display: flex; gap: 2px; margin-inline-start: -7px; }

			.z2o-composer { display: flex; align-items: flex-end; gap: 6px; padding: 6px 6px 6px 10px; border-radius: 12px;
				border: 1px solid var(--z2o-line); background: var(--material-background, Field); flex-shrink: 0; }
			.z2o-composer:focus-within { border-color: var(--z2o-accent); }
			.z2o-input { flex: 1; border: 0; outline: none; resize: none; background: transparent; color: inherit; font: inherit;
				line-height: 1.4; padding: 3px 0; margin: 0; min-height: 1.4em; max-height: 140px; }
			.z2o-round { width: 26px; height: 26px; border-radius: 50%; border: 0; display: inline-flex; align-items: center;
				justify-content: center; padding: 0; flex-shrink: 0; }
			.z2o-send { background: var(--z2o-accent); color: white; }
			.z2o-stop { background: var(--z2o-soft); border: 1px solid var(--z2o-line); }
			.z2o-round[hidden] { display: none; }`;
	},

	_hasPDF(item) {
		if (!item) return false;
		if (item.isAttachment()) return item.isPDFAttachment();
		if (!item.isRegularItem()) return false;
		return Zotero.Items.get(item.getAttachments()).some(a => a.isPDFAttachment());
	},

	/**
	 * The PDF the section is about: the one open in the reader tab, else the paper's best PDF
	 */
	async _attachmentFor(body, item, tabType) {
		if (tabType == "reader") {
			let att = this._selectedPDF(body.ownerGlobal);
			if (att) return att;
		}
		if (!item) return null;
		if (item.isAttachment()) return item.isPDFAttachment() ? item : null;
		let best = await item.getBestAttachment();
		if (best?.isPDFAttachment()) return best;
		return Zotero.Items.get(item.getAttachments()).find(a => a.isPDFAttachment()) || null;
	},

	async _show(body, item, tabType) {
		let att = await this._attachmentFor(body, item, tabType);
		body._z2oAttachmentID = att?.id ?? null;
		await this._ensureLoaded(att?.id);
		this._render(body);
	},

	_chat(attID, create) {
		let chat = this._chats.get(attID);
		if (!chat && create) {
			chat = {
				sessionID: null, started: false, source: null, pdf: null, editNotes: false, model: null,
				sessions: [], messages: [], proc: null, busy: false, stopped: false,
			};
			this._chats.set(attID, chat);
		}
		return chat;
	},

	/**
	 * Re-render every pane showing this PDF, at most once per RENDER_DELAY while text streams in
	 */
	_update(attID) {
		if (this._renderTimers.has(attID)) return;
		this._renderTimers.set(attID, setTimeout(() => {
			this._renderTimers.delete(attID);
			for (let body of this._bodies) {
				if (body._z2oAttachmentID == attID && body.isConnected) this._render(body);
			}
		}, this.RENDER_DELAY));
	},

	_render(body) {
		let doc = body.ownerDocument;
		let $ = sel => body.querySelector(sel);
		let log = $(".z2o-log");
		if (!log) return;
		let attID = body._z2oAttachmentID;
		let chat = attID ? this._chat(attID) : null;
		let atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;

		let nodes = [];
		if (!attID) {
			let empty = this._el(doc, "div", "z2o-empty");
			let inDock = body.classList.contains("z2o-dock-body");
			empty.append(this._el(doc, "div", null, this.t(inDock ? "ask-no-pdf-tab" : "ask-no-pdf")));
			nodes.push(empty);
		}
		else if (!chat?.messages.length) nodes.push(this._emptyState(doc, body));
		else {
			for (let msg of chat.messages) nodes.push(msg.role == "user" ? this._question(doc, msg) : this._answer(doc, msg));
		}
		log.replaceChildren(...nodes);
		if (atBottom || chat?.busy) log.scrollTop = log.scrollHeight;

		let model = chat?.model || this._lastModel || this.plugin.getPref("askModel");
		$(".z2o-model").textContent = model ? Z2OAskCore.modelLabel(model) : "";
		$(".z2o-send").disabled = !attID || !!chat?.busy;
		$(".z2o-send").hidden = !!chat?.busy;
		$(".z2o-stop").hidden = !chat?.busy;
		$(".z2o-delete").disabled = !chat?.messages.length || !!chat?.busy;
		$(".z2o-summary").disabled = !attID || !!chat?.busy;
		$(".z2o-input").disabled = !attID;
	},

	_emptyState(doc, body) {
		let empty = this._el(doc, "div", "z2o-empty");
		let icon = this._el(doc, "div", "z2o-empty-icon");
		icon.append(this._icon(doc, "sparkle"));
		let chips = this._el(doc, "div", "z2o-chips");
		for (let id of ["ask-chip-contribution", "ask-chip-method", "ask-chip-results", "ask-chip-limits"]) {
			let text = this.t(id);
			let chip = this._el(doc, "button", "z2o-chip", text);
			chip.addEventListener("click", () => this.ask(body, text));
			chips.append(chip);
		}
		empty.append(icon, this._el(doc, "div", null, this.t("ask-empty")), chips);
		return empty;
	},

	_question(doc, msg) {
		if (!msg.isSummary) return this._el(doc, "div", "z2o-q", msg.text);
		let q = this._el(doc, "div", "z2o-q z2o-q-summary");
		q.append(this._icon(doc, "sparkle"), this._el(doc, "span", null, msg.text));
		return q;
	},

	_answer(doc, msg) {
		let box = this._el(doc, "div", "z2o-a");
		let who = this._el(doc, "div", "z2o-who");
		who.append(this._icon(doc, "sparkle"), this._el(doc, "span", null, "Claude"));
		box.append(who);

		if (msg.summary) box.append(this._summaryCard(doc, msg.summary));
		else if (msg.text) {
			let md = this._el(doc, "div", "z2o-md");
			this._renderMarkdown(doc, md, msg.text);
			box.append(md);
		}
		if (!msg.done) {
			let pending = this._el(doc, "div", "z2o-pending");
			let dots = this._el(doc, "span", "z2o-dots");
			dots.append(this._el(doc, "span"), this._el(doc, "span"), this._el(doc, "span"));
			let status = { reading: "ask-status-reading", thinking: "ask-status-thinking", writing: "ask-status-writing" }[msg.status]
				|| (msg.isSummary ? "ask-status-summary" : "ask-status-starting");
			pending.append(dots, this._el(doc, "span", null, this.t(status)));
			box.append(pending);
		}
		for (let c of msg.noteChanges || []) {
			box.append(this._el(doc, "div", c.kind == "conflict" ? "z2o-error" : "z2o-info",
				this.t("ask-note-" + c.kind, { title: c.title || "-" })));
		}
		if (msg.stopped) box.append(this._el(doc, "div", "z2o-info", this.t("ask-stopped")));
		if (msg.error) box.append(this._el(doc, "div", "z2o-error", msg.error));
		if (msg.done && msg.text && !msg.error && !msg.summary) box.append(this._actions(doc, msg));
		return box;
	},

	_summaryCard(doc, s) {
		let card = this._el(doc, "div", "z2o-card");
		let title = this._el(doc, "div", "z2o-card-title");
		title.append(this._icon(doc, "note"), this._el(doc, "span", null, this.t("ask-summary-done")));
		card.append(title);
		if (s.oneLine) {
			let md = this._el(doc, "div", "z2o-md");
			this._renderMarkdown(doc, md, s.oneLine);
			card.append(md);
		}
		let list = this._el(doc, "ul");
		let item = (id, args) => list.append(this._el(doc, "li", null, this.t(id, args)));
		if (s.filled.length) item("ask-summary-filled", { sections: s.filled.join(", ") });
		if (s.kept.length) item("ask-summary-kept", { sections: s.kept.join(", ") });
		item(s.added ? "ask-summary-added" : "ask-summary-exists", { section: s.section });
		card.append(list);
		return card;
	},

	_actions(doc, msg) {
		let row = this._el(doc, "div", "z2o-actions");
		let add = this._button(doc, "z2o-ghost", "note", this.t("ask-add-to-note"));
		add.addEventListener("click", () => this.addToNote(doc.defaultView, msg));
		let copy = this._button(doc, "z2o-ghost", "copy", this.t("ask-copy"));
		copy.addEventListener("click", () => {
			Zotero.Utilities.Internal.copyTextToClipboard(msg.text);
			copy.lastChild.textContent = this.t("ask-copied");
		});
		row.append(add, copy);
		return row;
	},

	_el(doc, tag, cls, text) {
		let el = doc.createElementNS(this.HTML, tag);
		if (cls) el.className = cls;
		if (text !== undefined) el.textContent = text;
		return el;
	},

	_button(doc, cls, icon, label) {
		let button = this._el(doc, "button", cls);
		if (icon) button.append(this._icon(doc, icon));
		if (label) button.append(this._el(doc, "span", null, label));
		return button;
	},

	ICONS: {
		sparkle: [["path", { d: "M8 1.5l1.5 4.2 4.2 1.5-4.2 1.5L8 12.9 6.5 8.7 2.3 7.2l4.2-1.5z", fill: "currentColor" }],
			["path", { d: "M13 11.5l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5z", fill: "currentColor" }]],
		plus: [["path", { d: "M8 3v10M3 8h10", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round" }]],
		send: [["path", { d: "M8 12.5v-9M4 7.5l4-4 4 4", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round" }]],
		stop: [["rect", { x: "4.5", y: "4.5", width: "7", height: "7", rx: "1.5", fill: "currentColor" }]],
		copy: [["rect", { x: "5.5", y: "5.5", width: "8", height: "8", rx: "1.5", fill: "none", stroke: "currentColor", "stroke-width": "1.3" }],
			["path", { d: "M3.5 10.5h-.2A.8.8 0 0 1 2.5 9.7V3.3a.8.8 0 0 1 .8-.8h6.4a.8.8 0 0 1 .8.8v.2", fill: "none", stroke: "currentColor", "stroke-width": "1.3" }]],
		note: [["path", { d: "M3.5 2.5h6l3 3v8h-9z", fill: "none", stroke: "currentColor", "stroke-width": "1.3", "stroke-linejoin": "round" }],
			["path", { d: "M8 7.5v4M6 9.5h4", stroke: "currentColor", "stroke-width": "1.3", "stroke-linecap": "round" }]],
		trash: [["path", { d: "M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.4a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.4", fill: "none", stroke: "currentColor", "stroke-width": "1.3", "stroke-linecap": "round", "stroke-linejoin": "round" }]],
		chevron: [["path", { d: "M4.5 6l3.5 3.5L11.5 6", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" }]],
	},

	_icon(doc, name) {
		let svg = doc.createElementNS(this.SVG, "svg");
		svg.setAttribute("viewBox", "0 0 16 16");
		svg.setAttribute("aria-hidden", "true");
		svg.classList.add("z2o-icon-" + name);
		for (let [tag, attrs] of this.ICONS[name] || []) {
			let el = doc.createElementNS(this.SVG, tag);
			for (let [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
			svg.append(el);
		}
		return svg;
	},

	_renderMarkdown(doc, box, md) {
		let inline = (parent, text) => {
			for (let run of Z2OAskCore.inline(text)) {
				let node;
				if (run.code) node = this._el(doc, "code", null, run.text);
				else if (run.bold) node = this._el(doc, "strong", null, run.text);
				else if (run.italic) node = this._el(doc, "em", null, run.text);
				else if (run.href) {
					node = this._el(doc, "a", null, run.text);
					node.title = run.href;
					if (/^https?:/i.test(run.href)) node.addEventListener("click", () => Zotero.launchURL(run.href));
				}
				else node = doc.createTextNode(run.text);
				parent.append(node);
			}
		};
		let lines = (parent, text) => {
			text.split("\n").forEach((line, i) => {
				if (i) parent.append(this._el(doc, "br"));
				inline(parent, line);
			});
		};
		for (let block of Z2OAskCore.blocks(md)) {
			let el;
			switch (block.type) {
				case "heading":
					el = this._el(doc, "h" + Math.min(block.level + 2, 6));
					inline(el, block.text);
					break;
				case "para":
					el = this._el(doc, "p");
					lines(el, block.text);
					break;
				case "quote":
					el = this._el(doc, "blockquote");
					lines(el, block.text);
					break;
				case "code":
					el = this._el(doc, "pre");
					el.append(this._el(doc, "code", null, block.text));
					break;
				case "hr":
					el = this._el(doc, "hr");
					break;
				case "table": {
					el = this._el(doc, "table");
					block.rows.forEach((row, r) => {
						let tr = this._el(doc, "tr");
						for (let cell of row) {
							let td = this._el(doc, r ? "td" : "th");
							inline(td, cell);
							tr.append(td);
						}
						el.append(tr);
					});
					break;
				}
				case "list": {
					// Nested items become nested lists
					el = this._el(doc, block.ordered ? "ol" : "ul");
					let stack = [{ list: el, depth: 0 }];
					for (let item of block.items) {
						while (stack.length > 1 && item.depth < stack[stack.length - 1].depth) stack.pop();
						let top = stack[stack.length - 1];
						if (item.depth > top.depth && top.list.lastElementChild) {
							let sub = this._el(doc, block.ordered ? "ol" : "ul");
							top.list.lastElementChild.append(sub);
							stack.push({ list: sub, depth: item.depth });
						}
						let li = this._el(doc, "li");
						lines(li, item.text);
						stack[stack.length - 1].list.append(li);
					}
					break;
				}
			}
			if (el) box.append(el);
		}
	},

	// ------------------------------------------------------------ asking

	ask(body, text) {
		let attID = body._z2oAttachmentID;
		let input = body.querySelector(".z2o-input");
		let question = (text ?? input.value).trim();
		if (!attID || !question || this._chat(attID)?.busy) return;
		if (text === undefined) {
			input.value = "";
			this._autosize(input);
		}
		this._turn(attID, { question });
	},

	/**
	 * Summarizes the paper along the note template into its Pass 2 note
	 */
	summarize(attID, { auto }) {
		if (!attID || this._chat(attID)?.busy) return Promise.resolve();
		return this._turn(attID, { summary: true, display: this.t(auto ? "ask-summary-auto" : "ask-summary-request") });
	},

	async _turn(attID, { question = "", display, summary = false }) {
		// Continue the saved conversation, not a new one that would replace it
		await this._ensureLoaded(attID);
		let chat = this._chat(attID, true);
		if (chat.busy) return;
		let answer = { role: "assistant", question, text: "", status: "starting", done: false, isSummary: summary };
		chat.messages.push({ role: "user", text: display ?? question, isSummary: summary }, answer);
		chat.busy = true;
		chat.stopped = false;
		this._update(attID);
		try {
			await this._run(chat, Zotero.Items.get(attID), answer);
		}
		catch (e) {
			Zotero.logError(e);
			answer.error = e.message;
		}
		finally {
			chat.busy = false;
			chat.proc = null;
			answer.done = true;
			this._update(attID);
			// Unless the conversation was deleted meanwhile
			if (this._chats.get(attID) == chat) await this._saveChat(attID).catch(e => Zotero.logError(e));
		}
	},

	async _run(chat, att, answer) {
		let claude = await this.findClaude();
		if (!claude) throw new Error(this.t("ask-no-claude"));
		let pdf = await att.getFilePathAsync();
		if (!pdf) throw new Error(this.t("ask-file-missing"));
		let paper = att.parentItem || att;
		let summary = answer.isSummary;
		if (summary && !paper.isRegularItem()) throw new Error(this.t("ask-summary-no-paper"));

		let first = !chat.started;
		let text = null;
		if (first) {
			chat.sessionID = Services.uuid.generateUUID().toString().slice(1, -1);
			chat.sessions.push(chat.sessionID);
			chat.pdf = pdf;
			chat.editNotes = !!this.plugin.getPref("askEditNotes");
			// Zotero's text of the paper goes in the first message; Claude looks at the PDF's pages
			// for figures. Without text (not indexed, a scan), Claude reads the PDF.
			try {
				text = await att.attachmentText;
			}
			catch (e) {}
			chat.source = text?.trim() ? "text" : "pdf";
		}
		else if (chat.pdf != pdf) {
			// ZotMoov moved the PDF; the conversation still has the old path
			throw new Error(this.t("ask-pdf-moved"));
		}
		let hasNotes = paper.isRegularItem();
		let notes = hasNotes ? Zotero.Items.get(paper.getNotes()) : [];

		// Claude Code runs in a folder of its own holding the paper's Zotero notes, which it may
		// edit; the PDF's folder is added for reading only. Being --restricted, it can't reach
		// anything else.
		let dir = this._workDir(att);
		let exported = await this._exportNotes(dir, notes);
		// A summary goes into the note through the plugin, not by Claude editing it
		let allowEdits = chat.editNotes && hasNotes && !summary;

		let sections = this.plugin.getSections();
		let question = summary ? Z2OAskCore.summaryPrompt({ sections, language: this._language() }) : answer.question;
		let prompt = Z2OAskCore.prompt({
			question, first, title: paper.getField("title"), text,
			notes: hasNotes ? [...exported.keys()].map(name => PathUtils.join(dir, name)) : null,
		});
		let args = Z2OAskCore.args({
			sessionID: chat.sessionID, resume: !first, pdf: chat.pdf, source: chat.source,
			hasNotes, editNotes: chat.editNotes, allowEdits,
			model: String(this.plugin.getPref("askModel") || "").trim(),
			jsonSchema: summary ? Z2OAskCore.summarySchema(sections) : null,
		});

		let proc = await Subprocess.call({
			command: claude, arguments: args, workdir: dir, stderr: "pipe",
			environment: this._environment(), environmentAppend: true,
		});
		chat.proc = proc;
		let stderr = "";
		let readErr = (async () => {
			let s;
			while ((s = await proc.stderr.readString())) stderr += s;
		})().catch(() => {});
		try {
			await proc.stdin.write(prompt);
			await proc.stdin.close();
		}
		catch (e) {
			// Claude Code exited before reading the question; its output says why
		}

		let result = null;
		let sawInit = false;
		let handle = (ev) => {
			if (!ev) return;
			if (ev.type == "init") {
				sawInit = true;
				if (ev.model) chat.model = this._lastModel = ev.model;
			}
			else if (ev.type == "text") {
				answer.text += ev.text;
				answer.status = "writing";
			}
			else if (ev.type == "tool") {
				// Text before reading the paper ("Let me look at Figure 2") isn't part of the answer
				answer.text = "";
				answer.status = "reading";
			}
			else if (ev.type == "thinking" && !answer.text) answer.status = "thinking";
			else if (ev.type == "result") result = ev;
			this._update(att.id);
		};
		let buffer = "";
		for (;;) {
			let s = await proc.stdout.readString();
			if (!s) break;
			let { lines, rest } = Z2OAskCore.takeLines(buffer + s);
			buffer = rest;
			for (let line of lines) handle(Z2OAskCore.parseLine(line));
		}
		if (buffer.trim()) handle(Z2OAskCore.parseLine(buffer));
		let { exitCode } = await proc.wait();
		await readErr;

		// Edits are kept even when the answer was stopped or failed afterwards
		if (allowEdits) answer.noteChanges = await this._importNotes(dir, exported, paper);

		if (chat.stopped) {
			answer.stopped = true;
			if (sawInit) chat.started = true;
			return;
		}
		if (result && !result.isError) {
			chat.started = true;
			if (!summary) {
				answer.text = result.text || answer.text;
				return;
			}
			let data = result.structured;
			if (!data) {
				try {
					data = JSON.parse(result.text);
				}
				catch (e) {}
			}
			if (!data) throw new Error(this.t("ask-summary-failed"));
			answer.text = "";
			answer.summary = { ...(await this._writeSummary(paper, data)), oneLine: String(data.one_line || "") };
			return;
		}
		let message = (result?.text || stderr.trim().split("\n").slice(-5).join("\n") || `exit code ${exitCode}`).trim();
		// Claude Code no longer has the conversation (its old history gets cleaned up): start a new
		// one with this question, once
		if (!first && /no conversation found/i.test(message) && !answer.retried) {
			chat.started = false;
			answer.retried = true;
			answer.text = "";
			answer.status = "starting";
			return this._run(chat, att, answer);
		}
		throw new Error(message);
	},

	stop(attID) {
		let chat = attID && this._chat(attID);
		if (!chat?.busy) return;
		chat.stopped = true;
		this._kill(chat);
	},

	_kill(chat) {
		try {
			chat.proc?.kill();
		}
		catch (e) {}
	},

	// ------------------------------------------------------------ saved conversations

	/**
	 * Conversations are saved per PDF in <Zotero data folder>/zotero2obsidian/chats/, after every
	 * answer. Claude Code keeps its own copy of each conversation (for --resume) under
	 * ~/.claude/projects/; deleting a conversation deletes both.
	 */
	_chatsDir() {
		return PathUtils.join(Zotero.DataDirectory.dir, "zotero2obsidian", "chats");
	},

	_chatPath(att) {
		return PathUtils.join(this._chatsDir(), `${att.libraryID}-${att.key}.json`);
	},

	/**
	 * Where Claude Code runs for a PDF (holding copies of the paper's notes)
	 */
	_workDir(att) {
		return PathUtils.join(PathUtils.tempDir, "zotero2obsidian-claude", att.key);
	},

	/**
	 * Loads the PDF's saved conversation, if it isn't loaded and there is one
	 * @return {Promise<Boolean>} whether one was loaded
	 */
	_ensureLoaded(attID) {
		if (!attID || this._chats.has(attID)) return Promise.resolve(false);
		if (!this._loading.has(attID)) {
			this._loading.set(attID, this._loadChat(attID).finally(() => this._loading.delete(attID)));
		}
		return this._loading.get(attID);
	},

	async _loadChat(attID) {
		let att = Zotero.Items.get(attID);
		if (!att) return false;
		try {
			let path = this._chatPath(att);
			if (!(await IOUtils.exists(path))) return false;
			let saved = Z2OAskCore.chatFromJSON(await IOUtils.readJSON(path));
			if (!saved || this._chats.has(attID)) return false;
			this._chats.set(attID, { ...saved, proc: null, busy: false, stopped: false });
			return true;
		}
		catch (e) {
			Zotero.logError(e);
			return false;
		}
	},

	async _saveChat(attID) {
		let chat = this._chats.get(attID);
		let att = Zotero.Items.get(attID);
		if (!chat || !att) return;
		let path = this._chatPath(att);
		if (!chat.messages.length) {
			await IOUtils.remove(path, { ignoreAbsent: true });
			return;
		}
		await IOUtils.makeDirectory(this._chatsDir(), { createAncestors: true, ignoreExisting: true });
		await IOUtils.writeJSON(path, Z2OAskCore.chatToJSON(chat), { tmpPath: path + ".tmp" });
	},

	/**
	 * Deletes the PDF's conversation, after asking, and starts afresh
	 */
	async deleteChat(attID, win) {
		let chat = attID && this._chat(attID);
		if (!chat?.messages.length || chat.busy) return;
		if (win && !Services.prompt.confirm(win, this.t("ask-delete-title"), this.t("ask-delete-confirm"))) return;
		this._chats.delete(attID);
		this._update(attID);
		let att = Zotero.Items.get(attID);
		try {
			if (att) {
				await IOUtils.remove(this._chatPath(att), { ignoreAbsent: true });
				await IOUtils.remove(this._workDir(att), { recursive: true, ignoreAbsent: true });
			}
			await this._deleteTranscripts(chat.sessions);
		}
		catch (e) {
			Zotero.logError(e);
		}
	},

	/**
	 * For the settings pane
	 */
	async chatCount() {
		let dir = this._chatsDir();
		if (!(await IOUtils.exists(dir))) return 0;
		return (await IOUtils.getChildren(dir)).filter(p => /\.json$/i.test(p)).length;
	},

	/**
	 * Deletes every saved conversation (the settings pane asks first)
	 * @return {Promise<Number>} how many
	 */
	async deleteAllChats() {
		for (let chat of this._chats.values()) {
			chat.stopped = true;
			this._kill(chat);
		}
		let sessions = [...this._chats.values()].flatMap(c => c.sessions || []);
		this._chats.clear();
		let count = 0;
		let dir = this._chatsDir();
		if (await IOUtils.exists(dir)) {
			for (let path of await IOUtils.getChildren(dir)) {
				if (!/\.json$/i.test(path)) continue;
				try {
					sessions.push(...(Z2OAskCore.chatFromJSON(await IOUtils.readJSON(path))?.sessions || []));
				}
				catch (e) {}
				await IOUtils.remove(path, { ignoreAbsent: true });
				count++;
			}
		}
		await IOUtils.remove(PathUtils.join(PathUtils.tempDir, "zotero2obsidian-claude"), { recursive: true, ignoreAbsent: true });
		await this._deleteTranscripts(sessions);
		for (let body of this._bodies) {
			if (body.isConnected) this._render(body);
		}
		return count;
	},

	/**
	 * Deletes Claude Code's copies of these conversations. Only in its folders for this plugin's
	 * working folders ("…zotero2obsidian-claude…"), and only files named by the session IDs.
	 */
	async _deleteTranscripts(sessionIDs) {
		let ids = [...new Set(sessionIDs || [])].filter(id => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));
		if (!ids.length) return;
		let home = PathUtils.homeDir ?? Services.dirsvc.get("Home", Components.interfaces.nsIFile).path;
		let config = Services.env.get("CLAUDE_CONFIG_DIR") || PathUtils.join(home, ".claude");
		let root = PathUtils.join(config, "projects");
		if (!(await IOUtils.exists(root))) return;
		for (let dir of await IOUtils.getChildren(root)) {
			if (!/zotero2obsidian-claude/i.test(PathUtils.filename(dir))) continue;
			for (let id of ids) {
				await IOUtils.remove(PathUtils.join(dir, id + ".jsonl"), { ignoreAbsent: true });
				await IOUtils.remove(PathUtils.join(dir, id), { recursive: true, ignoreAbsent: true });
			}
		}
	},

	// ------------------------------------------------------------ summary into the Pass 2 note

	_summaryLabels() {
		let ids = {
			section: "ask-summary-section", oneLine: "ask-summary-one-line", claims: "ask-summary-claims",
			claim: "ask-summary-claim", evidence: "ask-summary-evidence", strength: "ask-summary-strength",
			assumptions: "ask-summary-assumptions", explicit: "ask-summary-explicit", implicit: "ask-summary-implicit",
			limitations: "ask-summary-limitations",
		};
		return Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, this.t(id)]));
	},

	/**
	 * The language answers and summaries are written in: Zotero's
	 */
	_language() {
		let locale = Services.locale.appLocaleAsBCP47 || "en";
		try {
			return new Intl.DisplayNames(["en"], { type: "language" }).of(locale.split("-")[0]) || "English";
		}
		catch (e) {
			return "English";
		}
	},

	/**
	 * Puts a summary into the paper's Pass 2 note (made if there is none): empty template sections
	 * get theirs, and the rest goes into a section of its own at the end. Nothing written is replaced.
	 */
	async _writeSummary(paper, data) {
		let labels = this._summaryLabels();
		let note = await this.plugin.ensurePass2Note(paper);
		let old = note.getNote();
		let { html, filled, kept, added } = Z2OAskCore.fillPass2(old, data, { sections: this.plugin.getSections(), labels });
		if (html != old) {
			note.setNote(html);
			await note.saveTx();
		}
		return { filled, kept, added, section: labels.section };
	},

	/**
	 * After a PDF tab is opened: summarize its paper once, if its Pass 2 note has no summary yet
	 */
	_scheduleAutoSummary(win) {
		if (!this.plugin.getPref("autoSummary")) return;
		let att = this._selectedPDF(win);
		let paper = att?.parentItem;
		if (!paper?.isRegularItem() || this._autoTried.has(paper.id)) return;
		clearTimeout(this._autoTimers.get(paper.id));
		this._autoTimers.set(paper.id, setTimeout(() => {
			this._autoTimers.delete(paper.id);
			// Only for the PDF still in front
			if (this._selectedPDF(win)?.id != att.id || this._autoTried.has(paper.id)) return;
			this._autoTried.add(paper.id);
			// One at a time
			this._autoQueue = this._autoQueue.then(() => this._autoSummary(att, paper)).catch(e => Zotero.logError(e));
		}, this.AUTO_DELAY));
	},

	async _autoSummary(att, paper) {
		let section = this.t("ask-summary-section");
		let sections = this.plugin.getSections();
		let done = Zotero.Items.get(paper.getNotes()).some((n) => {
			let html = n.getNote();
			return Z2OCore.isPass2Note(html, sections) && Z2OAskCore.hasSection(html, section);
		});
		if (done || this._chat(att.id)?.busy) return;
		this.plugin.debug(`Summarizing ${paper.key} into its Pass 2 note`);
		await this.summarize(att.id, { auto: true });
	},

	// ------------------------------------------------------------ Zotero notes as files

	/**
	 * Writes the paper's notes into `dir` as "<title> (<key>).html", replacing what an earlier
	 * question left there
	 * @return {Map<String, { id: Number, html: String }>} file name → the note as written
	 */
	async _exportNotes(dir, notes) {
		await IOUtils.makeDirectory(dir, { createAncestors: true, ignoreExisting: true });
		for (let path of await IOUtils.getChildren(dir)) {
			if (/\.html?$/i.test(path)) await IOUtils.remove(path);
		}
		let exported = new Map();
		for (let note of notes) {
			let name = Z2OAskCore.noteFileName(note.getNoteTitle(), note.key);
			let html = note.getNote();
			await IOUtils.writeUTF8(PathUtils.join(dir, name), html);
			exported.set(name, { id: note.id, html });
		}
		return exported;
	},

	/**
	 * Saves notes Claude changed back into Zotero, and new .html files as new child notes.
	 * A note changed in Zotero meanwhile is left alone. Deleted files don't delete notes.
	 * @return {Promise<{ kind: "updated"|"created"|"conflict", title: String }[]>}
	 */
	async _importNotes(dir, exported, paper) {
		let changes = [];
		for (let path of await IOUtils.getChildren(dir)) {
			let name = PathUtils.filename(path);
			if (!/\.html?$/i.test(name)) continue;
			let html = (await IOUtils.readUTF8(path)).replace(/^﻿/, "");
			let old = exported.get(name);
			try {
				if (old) {
					if (html == old.html) continue;
					let note = Zotero.Items.get(old.id);
					if (!note || note.deleted) continue;
					if (note.getNote() != old.html) {
						changes.push({ kind: "conflict", title: note.getNoteTitle() });
						continue;
					}
					note.setNote(html);
					await note.saveTx();
					changes.push({ kind: "updated", title: note.getNoteTitle() });
				}
				else if (html.trim()) {
					let note = new Zotero.Item("note");
					note.libraryID = paper.libraryID;
					note.parentID = paper.id;
					note.setNote(html);
					await note.saveTx();
					changes.push({ kind: "created", title: note.getNoteTitle() });
				}
			}
			catch (e) {
				Zotero.logError(e);
				changes.push({ kind: "conflict", title: name });
			}
		}
		return changes;
	},

	// ------------------------------------------------------------ Claude Code

	/**
	 * The `claude` executable: the path in settings, else where the native installer puts it, else PATH
	 */
	async findClaude() {
		let set = String(this.plugin.getPref("claudePath") || "").trim().replace(/^"|"$/g, "");
		if (set) return (await IOUtils.exists(set)) ? set : null;
		let home = PathUtils.homeDir ?? Services.dirsvc.get("Home", Components.interfaces.nsIFile).path;
		let candidates = Zotero.isWin
			? [PathUtils.join(home, ".local", "bin", "claude.exe")]
			: [PathUtils.join(home, ".local", "bin", "claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"];
		for (let path of candidates) {
			if (await IOUtils.exists(path)) return path;
		}
		try {
			return await Subprocess.pathSearch(Zotero.isWin ? "claude.exe" : "claude");
		}
		catch (e) {
			return null;
		}
	},

	/**
	 * On Windows, Zotero keeps the PATH it started with. Programs installed since (pdftoppm, which
	 * Claude Code needs to look at PDF pages) are on the PATH saved in the registry, so Claude Code
	 * gets that added.
	 */
	_environment() {
		if (!Zotero.isWin) return {};
		let env = Subprocess.getEnvironment();
		let name = Object.keys(env).find(k => k.toUpperCase() == "PATH") || "PATH";
		let parts = String(env[name] || "").split(";").filter(Boolean);
		let have = new Set(parts.map(p => p.toLowerCase()));
		let reg = Components.interfaces.nsIWindowsRegKey;
		for (let [root, path] of [
			[reg.ROOT_KEY_CURRENT_USER, "Environment"],
			[reg.ROOT_KEY_LOCAL_MACHINE, "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment"],
		]) {
			try {
				let key = Components.classes["@mozilla.org/windows-registry-key;1"].createInstance(reg);
				key.open(root, path, reg.ACCESS_READ);
				let value = key.hasValue("Path") ? key.readStringValue("Path") : "";
				key.close();
				for (let p of value.split(";").filter(Boolean)) {
					if (!have.has(p.toLowerCase())) {
						parts.push(p);
						have.add(p.toLowerCase());
					}
				}
			}
			catch (e) {}
		}
		return { [name]: parts.join(";") };
	},

	/**
	 * For the settings pane: where Claude Code is and whether it is logged in
	 * @return {Promise<{ path: String|null, loggedIn?: Boolean, plan?: String, error?: String }>}
	 */
	async checkClaude() {
		let path = await this.findClaude();
		if (!path) return { path: null };
		try {
			let proc = await Subprocess.call({ command: path, arguments: ["auth", "status"], stderr: "stdout" });
			let out = "";
			let s;
			while ((s = await proc.stdout.readString())) out += s;
			await proc.wait();
			let status = JSON.parse(out.slice(out.indexOf("{")));
			return { path, loggedIn: !!status.loggedIn, plan: status.subscriptionType || status.authMethod || "" };
		}
		catch (e) {
			return { path, error: e.message };
		}
	},

	// ------------------------------------------------------------ the note open in the right pane

	/**
	 * Inserts the answer at the cursor of the note open in the PDF reader's right pane,
	 * the way "Add to Note" does for annotations
	 */
	addToNote(win, msg) {
		let pane = win.ZoteroContextPane;
		let editor = win.Zotero_Tabs?.selectedType != "library" && pane?.context?.mode == "notes" ? pane.activeEditor : null;
		let instance = editor?.getCurrentInstance?.();
		if (!instance || instance._readOnly) {
			this.plugin._notify(this.t("add-to-note-no-note"));
			return;
		}
		// The editor's own message for inserting HTML, as EditorInstance.insertAnnotations() sends it
		instance._postMessage({ action: "insertHTML", pos: null, html: Z2OAskCore.toNoteHTML(msg.text) });
	},
};
