/* global Zotero, Z2OCore, Z2OAsk, Z2OAskCore, IOUtils, PathUtils, Localization, ChromeUtils, Services */

// Timers aren't guaranteed to be globals in a plugin's scope
var { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");

Zotero2Obsidian = {
	id: null,
	version: null,
	rootURI: null,

	PREF_PREFIX: "extensions.zotero2obsidian.",
	PREF_PANE_ID: "zotero2obsidian-prefpane",
	FTL: "zotero2obsidian.ftl",
	LOG_FILE: "zotero2obsidian.log",
	LOG_MAX_LINES: 500,

	// Wait this long after the last change before acting, so a burst (typing in a note,
	// dragging a paper to another collection) is handled once
	SYNC_DELAY: 3000,
	STARTUP_SYNC_DELAY: 5000,
	PDF_MOVE_DELAY: 2000,
	PASS2_DELAY: 2000,

	_notifierID: null,
	_timers: {},
	_syncQueue: Promise.resolve(),
	_pdfItemIDs: new Set(),
	// item ID → whether it is an opened file (its parent gets the note) rather than a new paper
	_pass2ItemIDs: new Map(),
	_l10n: null,

	init({ id, version, rootURI }) {
		this.id = id;
		this.version = version;
		this.rootURI = rootURI;
		// Before register(): at app startup the main window can load while register() waits
		Z2OAsk.plugin = this;
	},

	debug(msg) {
		Zotero.debug("Zotero2Obsidian: " + msg);
	},

	getPref(key) {
		return Zotero.Prefs.get(this.PREF_PREFIX + key, true);
	},

	getSections() {
		return String(this.getPref("sections") || "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
	},

	/**
	 * Localized text. Fluent wraps arguments in Unicode isolation marks, which only clutter a log.
	 */
	t(id, args) {
		if (!this._l10n) {
			let L = typeof Localization != "undefined" ? Localization : Zotero.getMainWindow()?.Localization;
			if (L) this._l10n = new L([this.FTL], true);
		}
		let text = this._l10n?.formatValueSync(id, args);
		return (text || id).replace(/[\u2068\u2069]/g, "");
	},

	// ------------------------------------------------------------ lifecycle

	async register() {
		await Zotero.PreferencePanes.register({
			pluginID: this.id,
			id: this.PREF_PANE_ID,
			src: this.rootURI + "preferences.xhtml",
			image: this.rootURI + "icons/icon.svg",
			scripts: [this.rootURI + "preferences.js"],
		});
		this._notifierID = Zotero.Notifier.registerObserver(this, ["item", "collection-item", "collection", "file"], "zotero2obsidian");
		this.registerPass2Template();
		this.registerAddToNoteShortcut();
		Z2OAsk.register(this);
		Zotero.uiReadyPromise.then(() => {
			if (this.getPref("autoSync")) this._schedule("sync", this.STARTUP_SYNC_DELAY, () => this.sync());
		});
	},

	unregister() {
		Z2OAsk.unregister();
		this.unregisterAddToNoteShortcut();
		if (this._notifierID) Zotero.Notifier.unregisterObserver(this._notifierID);
		for (let timer of Object.values(this._timers)) clearTimeout(timer);
		this._timers = {};
	},

	addToWindow(win) {
		let doc = win.document;
		win.MozXULElement.insertFTLIfNeeded(this.FTL);
		let popup = doc.getElementById("menu_ToolsPopup");
		if (popup && !doc.getElementById("zotero2obsidian-sync")) {
			let item = doc.createXULElement("menuitem");
			item.id = "zotero2obsidian-sync";
			item.setAttribute("data-l10n-id", "zotero2obsidian-menu-sync");
			item.addEventListener("command", () => this.syncFromMenu(win));
			popup.appendChild(item);
		}
		let itemMenu = doc.getElementById("zotero-itemmenu");
		if (itemMenu && !doc.getElementById("zotero2obsidian-sync-items")) {
			let item = doc.createXULElement("menuitem");
			item.id = "zotero2obsidian-sync-items";
			item.setAttribute("data-l10n-id", "zotero2obsidian-menu-sync-items");
			item.addEventListener("command", () => this.syncSelected(win));
			itemMenu.appendChild(item);
			this._onItemMenu = this._onItemMenu || (event => {
				let menuWin = event.target.ownerGlobal;
				let menuItem = menuWin.document.getElementById("zotero2obsidian-sync-items");
				if (event.target == event.currentTarget && menuItem) menuItem.hidden = !this._selectedPaperKeys(menuWin).length;
			});
			itemMenu.addEventListener("popupshowing", this._onItemMenu);
		}
		Z2OAsk.addToWindow(win);
	},

	removeFromWindow(win) {
		Z2OAsk.removeFromWindow(win);
		let doc = win.document;
		doc.getElementById("zotero2obsidian-sync")?.remove();
		doc.getElementById("zotero2obsidian-sync-items")?.remove();
		if (this._onItemMenu) doc.getElementById("zotero-itemmenu")?.removeEventListener("popupshowing", this._onItemMenu);
		doc.querySelector(`[href="${this.FTL}"]`)?.remove();
	},

	// ------------------------------------------------------------ "Add to Note" shortcut

	/**
	 * A key in the PDF reader that does what "Add to Note" does: text dragged over in the PDF
	 * (like the button in the popup over a selection), or else the selected annotations (like
	 * their context menu), goes into the note open in the right pane.
	 * The toolbar renders once per reader, which is when its <browser> can take the key listener.
	 */
	registerAddToNoteShortcut() {
		this._onReaderKeyDown = this._onReaderKeyDown.bind(this);
		this._onReaderToolbar = ({ reader }) => this._listenToReader(reader);
		Zotero.Reader.registerEventListener("renderToolbar", this._onReaderToolbar, this.id);
		// Readers opened before the plugin started
		for (let reader of Zotero.Reader._readers) this._listenToReader(reader);
	},

	unregisterAddToNoteShortcut() {
		if (!this._onReaderToolbar) return;
		Zotero.Reader.unregisterEventListener("renderToolbar", this._onReaderToolbar);
		for (let reader of Zotero.Reader._readers) {
			try {
				reader._iframe?.removeEventListener("keydown", this._onReaderKeyDown, true);
			}
			catch (e) {}
		}
		this._onReaderToolbar = null;
	},

	_listenToReader(reader) {
		// Keys pressed in the PDF itself (a frame inside the reader's frame) skip the reader's
		// window and go up from the <browser> holding the reader, so the listener goes there.
		// Adding the same listener twice is a no-op.
		reader?._iframe?.addEventListener("keydown", this._onReaderKeyDown, true);
	},

	/**
	 * "Ctrl+E" → whether the event is that key. Letters and digits are matched by
	 * physical key, so the shortcut also works while typing in Korean.
	 */
	_matchesShortcut(event, shortcut) {
		let parts = String(shortcut || "").split("+").map(s => s.trim()).filter(Boolean);
		let key = parts.pop();
		if (!key) return false;
		let mods = new Set(parts.map(s => s.toLowerCase()));
		let ctrl = mods.has("ctrl") || mods.has("control");
		let meta = mods.has("cmd") || mods.has("meta");
		if (event.ctrlKey != ctrl || event.metaKey != meta
			|| event.altKey != mods.has("alt") || event.shiftKey != mods.has("shift")) {
			return false;
		}
		if (/^[a-z]$/i.test(key)) return event.code == "Key" + key.toUpperCase();
		if (/^[0-9]$/.test(key)) return event.code == "Digit" + key;
		return event.key.toLowerCase() == key.toLowerCase();
	},

	_onReaderKeyDown(event) {
		if (!this._matchesShortcut(event, this.getPref("addToNoteShortcut"))) return;
		let reader = Zotero.Reader._readers.find(r => r._iframe == event.currentTarget);
		let state = reader?._internalReader?._state;
		if (!state) return;
		// Dragged-over text is held as an unsaved annotation by the popup over it
		let popup = state.primaryViewSelectionPopup || state.secondaryViewSelectionPopup;
		let ids = [...state.selectedAnnotationIDs];
		let annotations = popup?.annotation
			? [popup.annotation]
			// In the order the sidebar shows them, as the context menu does
			: state.annotations.filter(x => ids.includes(x.id));
		if (!annotations.length) return;
		event.preventDefault();
		event.stopPropagation();
		if (!reader._window.ZoteroContextPane?.activeEditor) {
			this._notify(this.t("add-to-note-no-note"));
			return;
		}
		// The JSON round trip brings the reader's objects into the plugin's scope
		reader._addToNote(JSON.parse(JSON.stringify(annotations)));
	},

	_notify(text) {
		let pw = new Zotero.ProgressWindow();
		pw.changeHeadline("Zotero2Obsidian");
		pw.addDescription(text);
		pw.show();
		pw.startCloseTimer(3000);
	},

	_schedule(name, delay, fn) {
		clearTimeout(this._timers[name]);
		this._timers[name] = setTimeout(() => {
			delete this._timers[name];
			fn().catch(e => Zotero.logError(e));
		}, delay);
	},

	// ------------------------------------------------------------ Zotero events

	notify(event, type, ids, extraData) {
		if (["item", "collection-item", "collection"].includes(type) && !["refresh", "redraw"].includes(event)) {
			if (this.getPref("autoSync")) this._schedule("sync", this.SYNC_DELAY, () => this.sync());
		}
		// A paper added to Zotero, or a PDF opened (for papers added before this plugin)
		if (this.getPref("autoPass2") && ((type == "item" && event == "add") || (type == "file" && event == "open"))) {
			for (let id of ids) this._pass2ItemIDs.set(id, type == "file");
			this._schedule("pass2", this.PASS2_DELAY, () => this.createPass2Notes());
		}
		if (this.getPref("movePdfs") && type == "collection-item" && (event == "add" || event == "remove")) {
			// ids are "<collectionID>-<itemID>"
			for (let id of ids) this._pdfItemIDs.add(Number(String(id).split("-")[1]));
			this._schedule("pdf", this.PDF_MOVE_DELAY, () => this.movePdfs());
		}
	},

	// ------------------------------------------------------------ sync

	/**
	 * Runs one sync after any that is already running.
	 * @param {String[]} [forceKeys] - papers whose notes get the Zotero text even where it was
	 *   edited in Obsidian
	 * @return {Promise<{ lines: String[], created: Number, updated: Number, overwritten: Number }>}
	 */
	sync({ dryRun = false, forceKeys = [] } = {}) {
		let run = this._syncQueue.then(() => this._sync(dryRun, forceKeys));
		this._syncQueue = run.catch(() => {});
		return run;
	},

	async _sync(dryRun, forceKeys) {
		let lines = [];
		let say = (id, args) => lines.push(this.t(id, args));
		try {
			return await this._syncVault(dryRun, forceKeys, lines, say);
		}
		catch (e) {
			Zotero.logError(e);
			say("log-error", { message: e.message });
			if (!dryRun) await this._writeLog(lines);
			return { lines, created: 0, updated: 0, overwritten: 0 };
		}
	},

	async _syncVault(dryRun, forceKeys, lines, say) {
		let vault = String(this.getPref("vaultPath") || "").trim().replace(/^"|"$/g, "");
		if (!vault) {
			say("log-no-vault");
			return { lines, created: 0, updated: 0, overwritten: 0 };
		}
		vault = PathUtils.normalize(vault).replace(/[\\/]+$/, "");
		if (!(await IOUtils.exists(vault))) {
			say("log-vault-missing", { path: vault });
			await this._writeLog(lines);
			return { lines, created: 0, updated: 0, overwritten: 0 };
		}
		let io = this._io();
		let papers = io.join(vault, this.getPref("papersFolder") || "Papers");
		let templatePath = io.join(vault, this.getPref("templatePath") || "Templates/paper-note.md");
		let templateText;
		if (await IOUtils.exists(templatePath)) {
			templateText = await io.read(templatePath);
		}
		else {
			templateText = await Zotero.File.getResourceAsync(this.rootURI + "templates/paper-note.md");
			say(dryRun ? "log-template-would-copy" : "log-template-copied", { path: templatePath });
			if (!dryRun) {
				await io.mkdir(PathUtils.parent(templatePath));
				await io.write(templatePath, templateText);
			}
		}
		if (!Z2OCore.splitNote(templateText.replace(/\r\n/g, "\n"))) {
			say("log-template-invalid", { path: templatePath });
			await this._writeLog(lines);
			return { lines, created: 0, updated: 0, overwritten: 0 };
		}
		let imgDir = io.join(vault, this.getPref("imageFolder") || (await this._defaultImageFolder(vault)));

		let { items, children, collections } = await this._collect();
		let labels = Z2OAsk._summaryLabels();
		let result = await Z2OCore.sync({
			vault, papers, imgDir, templateText, dryRun, forceKeys,
			sections: this.getSections(),
			// The summary Claude puts at the end of a Pass 2 note, for vault notes with that header,
			// and its parts (one-line summary, 5C, …) for vault notes with headers of their names
			optionalSections: [labels.section],
			optionalParts: { [labels.section]: Z2OAskCore.summaryParts(labels) },
			moveNotes: this.getPref("moveNotes"),
			today: new Date().toLocaleDateString("sv-SE"),
			items, children, collections,
		}, io, say, id => this.t(id));

		say(dryRun ? "log-summary-dry" : "log-summary", { created: result.created, updated: result.updated, papers: items.length });
		if (!dryRun && (lines.length > 1 || forceKeys.length)) await this._writeLog(lines);
		this.debug(lines.join("\n"));
		return { lines, ...result };
	},

	/**
	 * The vault's own attachment folder (Obsidian settings → Files and links) + /zotero
	 */
	async _defaultImageFolder(vault) {
		try {
			let app = await IOUtils.readJSON(PathUtils.join(vault, ".obsidian", "app.json"));
			let p = String(app.attachmentFolderPath || "");
			if (p && p != "/" && !p.startsWith(".")) return p.replace(/^\/+|\/+$/g, "") + "/zotero";
		}
		catch (e) {}
		return "Attachments/zotero";
	},

	/**
	 * The user library in the shape of the Zotero web API, which is what Z2OCore reads
	 */
	async _collect() {
		let libraryID = Zotero.Libraries.userLibraryID;
		await Zotero.Libraries.get(libraryID).waitForDataLoad("item");
		let items = [];
		let children = [];
		for (let item of await Zotero.Items.getAll(libraryID, false, false)) {
			if (item.deleted || item.isAnnotation()) continue;
			if (item.isNote()) {
				if (item.parentItemKey) {
					children.push({
						key: item.key, itemType: "note", parentItem: item.parentItemKey,
						note: item.getNote(), dateModified: item.dateModified,
					});
				}
				continue;
			}
			if (item.isAttachment()) {
				if (item.parentItemKey) {
					let filePath = item.getFilePath() || null;
					children.push({
						key: item.key, itemType: "attachment", parentItem: item.parentItemKey,
						contentType: item.attachmentContentType, filename: item.attachmentFilename,
						path: item.isLinkedFileAttachment() ? filePath : null, filePath,
					});
				}
				continue;
			}
			if (!item.isRegularItem()) continue;
			let json = item.toResponseJSON();
			if (json.data.title) items.push(json);
		}
		items.sort((a, b) => (a.data.dateModified < b.data.dateModified ? 1 : a.data.dateModified > b.data.dateModified ? -1 : 0));
		let collections = Zotero.Collections.getByLibrary(libraryID, true)
			.filter(c => !c.deleted)
			.map(c => ({ key: c.key, name: c.name, parentCollection: c.parentKey || null }));
		return { items, children, collections };
	},

	_io() {
		let sep = Zotero.isWin ? "\\" : "/";
		let caseless = Zotero.isWin || Zotero.isMac;
		let listMarkdown = async (dir) => {
			let out = [];
			if (!(await IOUtils.exists(dir))) return out;
			let subdirs = [];
			for (let path of (await IOUtils.getChildren(dir)).sort()) {
				let name = PathUtils.filename(path);
				if (name.startsWith(".")) continue;
				let info = await IOUtils.stat(path);
				if (info.type == "directory") subdirs.push(path);
				else if (/\.md$/i.test(name)) out.push(path);
			}
			for (let sub of subdirs) out.push(...(await listMarkdown(sub)));
			return out;
		};
		return {
			sep,
			join: (base, rel) => PathUtils.join(base, ...String(rel).split(/[\\/]+/).filter(Boolean)),
			parent: p => PathUtils.parent(p),
			leaf: p => PathUtils.filename(p),
			same: (a, b) => (caseless ? a.toLowerCase() == b.toLowerCase() : a == b),
			listMarkdown,
			read: async p => (await IOUtils.readUTF8(p)).replace(/^\uFEFF/, ""),
			write: (p, text) => IOUtils.writeUTF8(p, text),
			exists: p => IOUtils.exists(p),
			size: async p => (await IOUtils.stat(p)).size,
			mkdir: p => IOUtils.makeDirectory(p, { createAncestors: true, ignoreExisting: true }),
			copy: (a, b) => IOUtils.copy(a, b),
			move: (a, b) => IOUtils.move(a, b, { noOverwrite: true }),
		};
	},

	get logPath() {
		return PathUtils.join(Zotero.DataDirectory.dir, this.LOG_FILE);
	},

	async _writeLog(lines) {
		let stamp = new Date().toLocaleString("sv-SE").slice(0, 16);
		let old = [];
		try {
			old = (await IOUtils.readUTF8(this.logPath)).split("\n").filter(Boolean);
		}
		catch (e) {}
		let all = old.concat(lines.map(l => `[${stamp}] ${l}`)).slice(-this.LOG_MAX_LINES);
		await IOUtils.writeUTF8(this.logPath, all.join("\n") + "\n");
	},

	async readLog() {
		try {
			return await IOUtils.readUTF8(this.logPath);
		}
		catch (e) {
			return "";
		}
	},

	// For the preferences pane
	checkClaude() {
		return Z2OAsk.checkClaude();
	},

	chatCount() {
		return Z2OAsk.chatCount();
	},

	deleteAllChats() {
		return Z2OAsk.deleteAllChats();
	},

	syncFromMenu(win) {
		return this._syncWithProgress(win, {});
	},

	/**
	 * Keys of the papers selected in the library, or of the papers of selected notes and PDFs
	 */
	_selectedPaperKeys(win) {
		let keys = new Set();
		for (let item of win.ZoteroPane?.getSelectedItems() || []) {
			let paper = item.isRegularItem() ? item : item.parentItem;
			if (paper?.isRegularItem() && paper.libraryID == Zotero.Libraries.userLibraryID) keys.add(paper.key);
		}
		return [...keys];
	},

	/**
	 * Bring the selected papers' Zotero notes over again, including sections edited in
	 * Obsidian (which automatic syncs leave alone), after asking when such edits would be lost
	 */
	async syncSelected(win) {
		let forceKeys = this._selectedPaperKeys(win);
		if (!forceKeys.length) return;
		let preview = await this.sync({ dryRun: true, forceKeys });
		if (preview.overwritten && !Services.prompt.confirm(win, this.t("sync-overwrite-title"),
			this.t("sync-overwrite-confirm", { count: preview.overwritten }))) {
			return;
		}
		await this._syncWithProgress(win, { forceKeys });
	},

	async _syncWithProgress(win, opts) {
		let progress = new Zotero.ProgressWindow({ window: win });
		progress.changeHeadline("Zotero → Obsidian");
		try {
			let { lines } = await this.sync(opts);
			let shown = lines.slice(-4);
			for (let line of shown) progress.addDescription(line);
		}
		catch (e) {
			Zotero.logError(e);
			progress.addDescription(this.t("log-error", { message: e.message }));
		}
		progress.show();
		progress.startCloseTimer(6000);
	},

	// ------------------------------------------------------------ Pass 2 notes (Better Notes)

	_betterNotes() {
		let api = Zotero.BetterNotes?.api;
		return api?.template?.getTemplateText && api.note?.insert ? api : null;
	},

	/**
	 * Add the Pass 2 note template to Better Notes if it isn't there yet.
	 * Better Notes may start after this plugin, so wait for it for a while.
	 */
	async registerPass2Template() {
		for (let i = 0; i < 30; i++) {
			let bn = this._betterNotes();
			if (bn && bn.template.getTemplateKeys().length) {
				let name = this.getPref("pass2Template");
				if (!bn.template.getTemplateText(name)) {
					let text = await Zotero.File.getResourceAsync(this.rootURI + "templates/pass2-note.html");
					bn.template.setTemplate({ name, text: text.trim() });
					this.debug(`Added Better Notes template "${name}"`);
				}
				return;
			}
			await Zotero.Promise.delay(2000);
		}
		this.debug("Better Notes not found; Pass 2 notes won't be created automatically");
	},

	/**
	 * The paper's Pass 2 note (the latest, if several), made from the Better Notes template, or
	 * from the bundled one without Better Notes, if there is none
	 */
	async ensurePass2Note(paper) {
		let sections = this.getSections();
		let notes = Zotero.Items.get(paper.getNotes()).filter(n => !n.deleted && Z2OCore.isPass2Note(n.getNote(), sections));
		if (notes.length) return notes.sort((a, b) => (a.dateModified < b.dateModified ? 1 : -1))[0];
		let note = new Zotero.Item("note");
		note.libraryID = paper.libraryID;
		note.parentID = paper.id;
		let bn = this._betterNotes();
		let name = this.getPref("pass2Template");
		if (bn && bn.template.getTemplateText(name)) {
			await note.saveTx();
			let html = await bn.template.runItemTemplate(name, { itemIds: [paper.id], targetNoteId: note.id });
			await bn.note.insert(note, html, -1);
		}
		else {
			note.setNote(await Zotero.File.getResourceAsync(this.rootURI + "templates/pass2-note.html"));
			await note.saveTx();
		}
		return note;
	},

	async createPass2Notes() {
		let pending = [...this._pass2ItemIDs];
		this._pass2ItemIDs.clear();
		let bn = this._betterNotes();
		let name = this.getPref("pass2Template");
		if (!bn || !bn.template.getTemplateText(name)) return;
		let sections = this.getSections();
		let papers = new Map();
		for (let [id, opened] of pending) {
			let item = Zotero.Items.get(id);
			// Notes and attachments added to a paper don't count as adding the paper
			let paper = opened ? item?.parentItem : item;
			if (paper && paper.isRegularItem() && !paper.deleted) papers.set(paper.id, paper);
		}
		for (let paper of papers.values()) {
			if (Zotero.Items.get(paper.getNotes()).some(n => Z2OCore.isPass2Note(n.getNote(), sections))) continue;
			let note = new Zotero.Item("note");
			note.libraryID = paper.libraryID;
			note.parentID = paper.id;
			await note.saveTx();
			let html = await bn.template.runItemTemplate(name, { itemIds: [paper.id], targetNoteId: note.id });
			await bn.note.insert(note, html, -1);
			this.debug(`Created a Pass 2 note for ${paper.key}`);
		}
	},

	// ------------------------------------------------------------ PDFs (ZotMoov)

	/**
	 * After a paper changes collection, have ZotMoov move its linked files into the new
	 * collection's folder. Only files ZotMoov already manages (inside its folder) are touched,
	 * and only when ZotMoov sorts files into collection subfolders.
	 */
	async movePdfs() {
		let ids = [...this._pdfItemIDs];
		this._pdfItemIDs.clear();
		let zotmoov = Zotero.ZotMoov;
		if (!zotmoov || typeof zotmoov.move != "function") return;
		let dst = Zotero.Prefs.get("extensions.zotmoov.dst_dir", true);
		if (!dst
				|| !Zotero.Prefs.get("extensions.zotmoov.enable_subdir_move", true)
				|| Zotero.Prefs.get("extensions.zotmoov.file_behavior", true) != "move") {
			return;
		}
		let prefix = PathUtils.join(dst, "x").slice(0, -1);
		let io = this._io();
		let attachments = [];
		for (let item of Zotero.Items.get(ids)) {
			if (!item || item.deleted || !item.isRegularItem()) continue;
			for (let att of Zotero.Items.get(item.getAttachments())) {
				let path = att.isLinkedFileAttachment() && att.getFilePath();
				if (path && io.same(path.slice(0, prefix.length), prefix)) attachments.push(att);
			}
		}
		if (!attachments.length) return;
		this.debug(`Moving ${attachments.length} file(s) with ZotMoov`);
		await zotmoov.move(attachments, dst, zotmoov.getBasePrefs());
	},
};
