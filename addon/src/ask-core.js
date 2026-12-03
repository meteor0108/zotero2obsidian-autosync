/* exported Z2OAskCore */

/**
 * The "Ask Claude" pane, the parts that don't need Zotero (so they run under Node for tests):
 * the Claude Code command line, its stream-json output, a small Markdown reader for showing
 * answers in the pane, and turning an answer into HTML for a Zotero note.
 *
 * Claude Code runs with the user's own login and --restricted (file tools confined to its folders),
 * in a folder holding the paper's Zotero notes as HTML files, with the PDF's folder added.
 * It may read both, and edit or create files only in its own folder (the notes).
 */
var Z2OAskCore = {
	/**
	 * @param {Object} o
	 * @param {"pdf"|"text"} o.source - "text": Zotero's text of the paper is in the first message;
	 *   "pdf": there is none, so Claude reads the PDF
	 * @param {String} o.pdf - the PDF's path
	 * @param {Boolean} o.hasNotes - whether the paper can have notes (a PDF on its own can't)
	 * @param {Boolean} o.editNotes - whether Claude may edit them
	 */
	systemPrompt({ source, pdf, hasNotes, editNotes }) {
		let pages = "with the Read tool's pages parameter (at most 20 pages at a time)";
		let lines = [
			"You are helping a researcher read one paper, which they have open in Zotero next to this conversation.",
			source == "pdf"
				? `The paper is the PDF at "${pdf}". Read it ${pages} before you answer the first question.`
				: `The text of the paper, as Zotero extracted it, is in the first message. When you need a figure, a table or an equation as laid out, read those pages of the PDF at "${pdf}" ${pages}.`,
			"Other files in the PDF's folder are other papers and the researcher's Obsidian notes: read them only when asked.",
		];
		if (hasNotes) {
			lines.push(
				"The current folder holds the paper's Zotero notes, one HTML file each, named \"<note title> (<note key>).html\". "
				+ "Each message lists their paths in <notes>. "
				+ "They are written out again before every question, so read a note again before relying on it or editing it.",
			);
			if (editNotes) {
				lines.push(
					"You may edit these notes, and create a new .html file there to add a new note, but only when the researcher asks. "
					+ "Change only what was asked and keep the HTML Zotero uses (h1/h2/h3, p, ul/ol, strong, and the data- attributes and img tags as they are). "
					+ "Zotero picks up the changes when you finish; deleting a file doesn't delete the note. After editing, say which notes you changed.",
				);
			}
			else lines.push("You can read these notes but not change them.");
		}
		lines.push(
			"Answer from the paper and point to the section, figure, table or page you rely on. When the paper doesn't say, say so, and mark anything you add from general knowledge.",
			"Answer in the language of the question.",
			"Your answer is shown in a narrow side pane that renders basic Markdown (headings, bold, lists, code, tables) but not LaTeX: write math as plain text or Unicode. Keep answers short unless asked for detail.",
		);
		return lines.join("\n");
	},

	/**
	 * "<note title> (<key>).html", the title cut to what a file name can hold
	 */
	noteFileName(title, key) {
		let t = String(title || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim()
			.replace(/[. ]+$/, "").slice(0, 60).trim();
		return `${t || "Untitled"} (${key}).html`;
	},

	/**
	 * The text sent for a question. The first one names the paper and, in text mode, carries it.
	 * Every one lists the note files as they are now (`notes`: their full paths; null when the
	 * paper can't have notes): Claude has only the Read tool, which can't list a folder, and the
	 * notes are written out again before each question, so the list can change.
	 */
	prompt({ question, first, title, text, notes = null }) {
		let parts = [];
		if (first && title) parts.push(`Paper: ${title}`);
		if (first && text) parts.push(`<paper>\n${text.trim()}\n</paper>`);
		if (notes) {
			parts.push(notes.length
				? `<notes>\nThe paper's Zotero notes, as files you can read with the Read tool:\n${notes.map(p => `- ${p}`).join("\n")}\n</notes>`
				: "<notes>\nThe paper has no Zotero notes yet.\n</notes>");
		}
		parts.push(question);
		return parts.join("\n\n");
	},

	/**
	 * Arguments for `claude`. The first question starts the session under `sessionID`,
	 * later ones resume it. The prompt goes in on stdin.
	 * `editNotes` is what the conversation was started with (Claude Code keeps the first system
	 * prompt for the whole conversation); `allowEdits` whether this question gets the tools for it.
	 * With `jsonSchema`, the answer is JSON matching it (the result's structured_output).
	 */
	args({ sessionID, resume, model, source, pdf, hasNotes, editNotes, allowEdits = editNotes, jsonSchema }) {
		let edit = !!(hasNotes && allowEdits);
		let pdfDir = String(pdf).replace(/[\\/][^\\/]*$/, "");
		let args = [
			"-p",
			"--output-format", "stream-json", "--verbose", "--include-partial-messages",
			"--restricted",
			"--add-dir", pdfDir,
			// Writes outside the current folder (the notes) would need approval, which nobody
			// gives: --permission-prompts none denies them
			"--tools", edit ? "Read,Edit,Write" : "Read",
			"--allowedTools", ...(edit ? ["Read", "Edit(./**)", "Write(./**)"] : ["Read"]),
			"--permission-prompts", "none",
			"--strict-mcp-config",
			"--disable-slash-commands",
			"--system-prompt", this.systemPrompt({ source, pdf, hasNotes, editNotes: !!(hasNotes && editNotes) }),
		];
		if (jsonSchema) args.push("--json-schema", JSON.stringify(jsonSchema));
		if (model) args.push("--model", model);
		args.push(resume ? "--resume" : "--session-id", sessionID);
		return args;
	},

	/**
	 * "claude-opus-5-5" → "Opus 5.5", "sonnet" → "Sonnet"
	 */
	modelLabel(id) {
		let m = /^(?:claude-)?([a-z]+)(?:-(\d+))?(?:-(\d{1,2}))?(?:-\d{8})?$/i.exec(String(id || "").trim());
		if (!m) return String(id || "");
		let name = m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
		return [name, m[2] ? m[2] + (m[3] ? "." + m[3] : "") : ""].filter(Boolean).join(" ");
	},

	/**
	 * One line of `--output-format stream-json` → what the pane needs from it, or null.
	 * @return {{ type: "init", sessionID: String, model: String }
	 *   | { type: "text", text: String }
	 *   | { type: "tool", name: String }
	 *   | { type: "thinking" }
	 *   | { type: "result", text: String, isError: Boolean, structured: Object|null }
	 *   | null}
	 */
	parseLine(line) {
		let m;
		try {
			m = JSON.parse(line);
		}
		catch (e) {
			return null;
		}
		if (!m || typeof m != "object" || m.parent_tool_use_id) return null;
		if (m.type == "system" && m.subtype == "init") return { type: "init", sessionID: m.session_id, model: m.model || null };
		if (m.type == "result") {
			return {
				type: "result", text: String(m.result ?? ""), isError: !!m.is_error || m.subtype != "success",
				structured: m.structured_output && typeof m.structured_output == "object" ? m.structured_output : null,
			};
		}
		if (m.type != "stream_event" || !m.event) return null;
		let e = m.event;
		if (e.type == "content_block_start") {
			let block = e.content_block || {};
			if (block.type == "tool_use") return { type: "tool", name: String(block.name || "") };
			if (block.type == "thinking") return { type: "thinking" };
		}
		if (e.type == "content_block_delta" && e.delta?.type == "text_delta") return { type: "text", text: String(e.delta.text || "") };
		return null;
	},

	/**
	 * Splits what has arrived so far into whole lines and the incomplete rest.
	 */
	takeLines(buffer) {
		let lines = buffer.split("\n");
		let rest = lines.pop();
		return { lines: lines.map(l => l.replace(/\r$/, "")).filter(Boolean), rest };
	},

	// ------------------------------------------------------------ Markdown for the pane

	/**
	 * Enough Markdown to show an answer: headings, paragraphs, lists, quotes, code, tables, rules.
	 * @return {Object[]} blocks: { type: "heading", level, text } | { type: "para", text }
	 *   | { type: "list", ordered, items: [{ text, depth }] } | { type: "quote", text }
	 *   | { type: "code", text } | { type: "table", rows: String[][] } | { type: "hr" }
	 */
	blocks(md) {
		let lines = String(md || "").replace(/\r\n/g, "\n").split("\n");
		let out = [];
		let para = null;
		let end = () => {
			para = null;
		};
		for (let i = 0; i < lines.length; i++) {
			let line = lines[i];
			let m;
			if ((m = /^\s*(```|~~~)/.exec(line))) {
				end();
				let code = [];
				for (i++; i < lines.length && !lines[i].trim().startsWith(m[1]); i++) code.push(lines[i]);
				out.push({ type: "code", text: code.join("\n") });
				continue;
			}
			if (!line.trim()) {
				end();
				continue;
			}
			if ((m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) {
				end();
				out.push({ type: "heading", level: m[1].length, text: m[2] });
				continue;
			}
			if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
				end();
				out.push({ type: "hr" });
				continue;
			}
			if (/^\s*\|/.test(line)) {
				end();
				let rows = [];
				for (; i < lines.length && /^\s*\|/.test(lines[i]); i++) {
					let row = lines[i].trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
					if (!row.every(c => /^:?-+:?$/.test(c))) rows.push(row);
				}
				i--;
				out.push({ type: "table", rows });
				continue;
			}
			if ((m = /^\s*>\s?(.*)$/.exec(line))) {
				let last = out[out.length - 1];
				if (para === last && last?.type == "quote") last.text += "\n" + m[1];
				else {
					end();
					para = { type: "quote", text: m[1] };
					out.push(para);
				}
				continue;
			}
			if ((m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line))) {
				let ordered = /\d/.test(m[2]);
				let depth = Math.floor(m[1].replace(/\t/g, "  ").length / 2);
				let last = out[out.length - 1];
				if (!(para === last && last?.type == "list" && (depth > 0 || last.ordered == ordered))) {
					end();
					para = { type: "list", ordered, items: [] };
					out.push(para);
				}
				para.items.push({ text: m[3], depth });
				continue;
			}
			if (para?.type == "list" && /^\s+\S/.test(line)) {
				para.items[para.items.length - 1].text += "\n" + line.trim();
				continue;
			}
			if (para?.type == "para") {
				para.text += "\n" + line;
				continue;
			}
			end();
			para = { type: "para", text: line };
			out.push(para);
		}
		return out;
	},

	/**
	 * Inline Markdown → runs: { text, bold?, italic?, code?, href? }
	 */
	inline(text) {
		let out = [];
		let re = /`([^`]+)`|\*\*(.+?)\*\*|__(.+?)__|\*([^*\s][^*]*?)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
		let pos = 0;
		let m;
		while ((m = re.exec(text))) {
			if (m.index > pos) out.push({ text: text.slice(pos, m.index) });
			if (m[1] !== undefined) out.push({ text: m[1], code: true });
			else if (m[2] !== undefined || m[3] !== undefined) out.push({ text: m[2] ?? m[3], bold: true });
			else if (m[4] !== undefined) out.push({ text: m[4], italic: true });
			else out.push({ text: m[5], href: m[6] });
			pos = re.lastIndex;
		}
		if (pos < text.length) out.push({ text: text.slice(pos) });
		return out;
	},

	// ------------------------------------------------------------ Markdown → Zotero note HTML

	escapeHTML(s) {
		return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
	},

	inlineHTML(text) {
		return this.inline(text).map((r) => {
			let t = this.escapeHTML(r.text);
			if (r.code) return `<code>${t}</code>`;
			if (r.bold) return `<strong>${t}</strong>`;
			if (r.italic) return `<em>${t}</em>`;
			if (r.href) return `<a href="${this.escapeHTML(r.href)}">${t}</a>`;
			return t;
		}).join("");
	},

	/**
	 * An answer as HTML for inserting into a Zotero note. Headings start at h3, so an answer
	 * put inside a Pass 2 note doesn't split it into new h2 sections.
	 */
	toNoteHTML(md) {
		let lines = text => text.split("\n").map(l => this.inlineHTML(l)).join("<br>");
		let out = [];
		for (let b of this.blocks(md)) {
			switch (b.type) {
				case "heading": {
					let h = Math.min(b.level + 2, 6);
					out.push(`<h${h}>${this.inlineHTML(b.text)}</h${h}>`);
					break;
				}
				case "para":
					out.push(`<p>${lines(b.text)}</p>`);
					break;
				case "quote":
					out.push(`<blockquote><p>${lines(b.text)}</p></blockquote>`);
					break;
				case "code":
					out.push(`<pre>${this.escapeHTML(b.text)}</pre>`);
					break;
				case "hr":
					out.push("<hr>");
					break;
				case "table":
					out.push("<table>" + b.rows.map((row, r) => "<tr>"
						+ row.map(c => (r ? `<td>${this.inlineHTML(c)}</td>` : `<th>${this.inlineHTML(c)}</th>`)).join("")
						+ "</tr>").join("") + "</table>");
					break;
				case "list": {
					// Deeper items open a list inside the item before them
					let tag = b.ordered ? "ol" : "ul";
					let html = "";
					let open = [];
					for (let item of b.items) {
						while (open.length && item.depth < open[open.length - 1]) {
							html += `</li></${tag}>`;
							open.pop();
						}
						if (!open.length || item.depth > open[open.length - 1]) {
							html += `<${tag}>`;
							open.push(item.depth);
						}
						else html += "</li>";
						html += `<li>${lines(item.text)}`;
					}
					html += `</li></${tag}>`.repeat(open.length);
					out.push(html);
					break;
				}
			}
		}
		return out.join("");
	},

	// ------------------------------------------------------------ saved conversations

	CHAT_VERSION: 1,

	/**
	 * A conversation as saved: what is needed to show it and to continue it in Claude Code
	 */
	chatToJSON(chat) {
		let messages = [];
		for (let m of chat.messages || []) {
			if (m.role == "user") messages.push({ role: "user", text: String(m.text || ""), isSummary: !!m.isSummary });
			else if (m.done) {
				messages.push({
					role: "assistant", question: String(m.question || ""), text: String(m.text || ""), isSummary: !!m.isSummary,
					summary: m.summary || null, noteChanges: m.noteChanges || [], error: m.error || null, stopped: !!m.stopped,
				});
			}
		}
		// A question whose answer isn't done isn't kept
		if (messages.length && messages[messages.length - 1].role == "user") messages.pop();
		return {
			version: this.CHAT_VERSION,
			sessionID: chat.sessionID || null, sessions: [...new Set([...(chat.sessions || []), chat.sessionID].filter(Boolean))],
			started: !!chat.started, source: chat.source || null, pdf: chat.pdf || null, editNotes: !!chat.editNotes,
			model: chat.model || null, messages,
		};
	},

	/**
	 * @return {Object|null} the conversation's fields, or null for something that isn't one
	 */
	chatFromJSON(data) {
		if (!data || typeof data != "object" || data.version != this.CHAT_VERSION || !Array.isArray(data.messages)) return null;
		let messages = data.messages.filter(m => m && (m.role == "user" || m.role == "assistant")).map(m => (m.role == "user"
			? { role: "user", text: String(m.text || ""), isSummary: !!m.isSummary }
			: {
				role: "assistant", question: String(m.question || ""), text: String(m.text || ""), isSummary: !!m.isSummary,
				summary: m.summary || null, noteChanges: Array.isArray(m.noteChanges) ? m.noteChanges : [],
				error: m.error || null, stopped: !!m.stopped, done: true, status: null,
			}));
		let sessions = Array.isArray(data.sessions) ? data.sessions.filter(x => typeof x == "string") : [];
		if (data.sessionID && !sessions.includes(data.sessionID)) sessions.push(data.sessionID);
		return {
			sessionID: data.sessionID || null, sessions, started: !!data.started && !!data.sessionID,
			source: data.source == "pdf" ? "pdf" : data.source == "text" ? "text" : null,
			pdf: data.pdf || null, editNotes: !!data.editNotes, model: data.model || null, messages,
		};
	},

	// ------------------------------------------------------------ summary along the note template

	/**
	 * The JSON a summary comes back as. `sections` are the Pass 2 note's h2 sections.
	 */
	summarySchema(sections) {
		let str = { type: "string" };
		let strings = { type: "array", items: str };
		let obj = (props) => ({ type: "object", additionalProperties: false, required: Object.keys(props), properties: props });
		return obj({
			one_line: str,
			five_c: obj({ category: str, context: str, correctness: str, contributions: str, clarity: str }),
			sections: { type: "array", items: obj({ name: { type: "string", enum: sections }, content: str }) },
			claims: { type: "array", items: obj({ claim: str, evidence: str, strength: str }) },
			assumptions: obj({ explicit: strings, implicit: strings }),
			limitations: strings,
		});
	},

	summaryPrompt({ sections, language }) {
		return [
			"Summarize this paper for the researcher's reading note, following their note template. Fill every field:",
			"- one_line: what is new, in one sentence.",
			"- five_c: Category (analysis / new method / prototype / survey), Context (the work and theory it builds on), "
				+ "Correctness (are the assumptions clear; which are doubtful), Contributions (what the authors claim), "
				+ "Clarity (is the core easy to grasp, and why).",
			"  For Contributions, quote the contributions as the paper states them, word for word and in the paper's own language "
				+ "(usually its list of contributions at the end of the introduction), each on its own line starting with \"- \", "
				+ "with nothing before the first one. Don't paraphrase or translate them. If the paper has no such statement, "
				+ "quote the sentences of the abstract or introduction that say what it contributes.",
			`- sections: one entry for each of these note sections, in this order: ${sections.map(s => `"${s}"`).join(", ")}. `
				+ "Write what each heading asks for, as short Markdown bullet points, citing the section, figure or table you rely on.",
			"- claims: the 3 to 5 key claims, each with its evidence (Fig/Table/§) and how convincing it is (high, medium or low, and why).",
			"- assumptions: the explicit and the implicit assumptions.",
			"- limitations: weaknesses, overstated results, missing comparisons and open questions.",
			`Write in ${language || "English"}. Be concise: this goes into a note.`,
			"Look at the PDF's pages only where the text isn't enough (figures, tables).",
		].join("\n");
	},

	_headerText(html) {
		return String(html).replace(/<[^>]*>/g, "").replace(/&nbsp;|&#160;/g, " ").trim();
	},

	_sameHeader(a, b) {
		return a.replace(/\s/g, "").toLowerCase() == b.replace(/\s/g, "").toLowerCase();
	},

	/**
	 * Whether a note has an h2 called `name`
	 */
	hasSection(html, name) {
		return [...String(html).matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/gi)].some(h => this._sameHeader(this._headerText(h[1]), name));
	},

	/**
	 * Puts a summary into a Pass 2 note's HTML: each template section that is empty gets its part;
	 * the rest goes into a `labels.section` h2 above the first h2, unless there is one. Nothing is replaced.
	 * @return {{ html: String, filled: String[], kept: String[], added: Boolean }} - sections filled,
	 *   sections left as they were because they had content, whether the summary section was added
	 */
	fillPass2(html, data, { labels }) {
		// Zotero wraps a note in <div data-schema-version="…">
		let wrap = /^(\s*<div\b[^>]*data-schema-version[^>]*>)([\s\S]*)(<\/div>\s*)$/i.exec(html);
		let [pre, body, post] = wrap ? [wrap[1], wrap[2], wrap[3]] : ["", html, ""];
		let filled = [];
		let kept = [];
		for (let s of data.sections || []) {
			if (!s?.name || !String(s.content || "").trim()) continue;
			let hs = [...body.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/gi)];
			let i = hs.findIndex(h => this._sameHeader(this._headerText(h[1]), s.name));
			if (i < 0) continue;
			let from = hs[i].index + hs[i][0].length;
			let to = i + 1 < hs.length ? hs[i + 1].index : body.length;
			let current = body.slice(from, to);
			if (this._headerText(current) || /<img\b/i.test(current)) {
				kept.push(s.name);
				continue;
			}
			body = body.slice(0, from) + this.toNoteHTML(s.content) + body.slice(to);
			filled.push(s.name);
		}
		// Above the template sections, so the note reads like the passes: the one-line summary and
		// 5C (Pass 1) first, then the sections written while reading (Pass 2)
		let added = !this.hasSection(body, labels.section);
		if (added) {
			let first = /<h2[^>]*>/i.exec(body);
			let at = first ? first.index : body.replace(/\s*$/, "").length;
			body = body.slice(0, at) + this.summaryHTML(data, labels) + body.slice(at);
		}
		return { html: pre + body + post, filled, kept, added };
	},

	/**
	 * The h3 parts of the summary section, in order. Each also syncs under a vault note header of
	 * the same name (the one-line summary and 5C into Pass 1).
	 */
	summaryParts(labels) {
		return [labels.oneLine, "5C", labels.claims, labels.assumptions, labels.limitations];
	},

	/**
	 * The parts of a summary that have no template section, as an h2 section of their own
	 */
	summaryHTML(data, labels) {
		let text = s => String(s || "").trim().split("\n").map(l => this.inlineHTML(l)).join("<br>");
		let list = items => (items || []).filter(x => String(x).trim()).map(x => `<li>${text(x)}</li>`).join("");
		let c = data.five_c || {};
		let five = [["Category", c.category], ["Context", c.context], ["Correctness", c.correctness],
			["Contributions", c.contributions], ["Clarity", c.clarity]];
		let out = `<h2>${this.escapeHTML(labels.section)}</h2>`;
		out += `<h3>${this.escapeHTML(labels.oneLine)}</h3><p>${text(data.one_line)}</p>`;
		// A value that is a list ("- …" lines, as the quoted contributions) becomes a list under its label
		let value = (v) => {
			let lines = String(v || "").trim().split("\n").map(l => l.trim()).filter(Boolean);
			if (lines.length && lines.every(l => /^[-*•]\s/.test(l))) return list(lines.map(l => l.replace(/^[-*•]\s+/, ""))).replace(/^/, "<ul>") + "</ul>";
			return ": " + text(v);
		};
		out += `<h3>5C</h3><ul>${five.map(([k, v]) => `<li><strong>${k}</strong>${value(v)}</li>`).join("")}</ul>`;
		let claims = (data.claims || []).filter(x => String(x?.claim || "").trim());
		if (claims.length) {
			out += `<h3>${this.escapeHTML(labels.claims)}</h3><table><tr>`
				+ [labels.claim, labels.evidence, labels.strength].map(h => `<th>${this.escapeHTML(h)}</th>`).join("") + "</tr>"
				+ claims.map(x => `<tr><td>${text(x.claim)}</td><td>${text(x.evidence)}</td><td>${text(x.strength)}</td></tr>`).join("")
				+ "</table>";
		}
		let a = data.assumptions || {};
		let explicit = list(a.explicit);
		let implicit = list(a.implicit);
		if (explicit || implicit) {
			out += `<h3>${this.escapeHTML(labels.assumptions)}</h3><ul>`;
			if (explicit) out += `<li><strong>${this.escapeHTML(labels.explicit)}</strong><ul>${explicit}</ul></li>`;
			if (implicit) out += `<li><strong>${this.escapeHTML(labels.implicit)}</strong><ul>${implicit}</ul></li>`;
			out += "</ul>";
		}
		let limits = list(data.limitations);
		if (limits) out += `<h3>${this.escapeHTML(labels.limitations)}</h3><ul>${limits}</ul>`;
		return out;
	},
};
