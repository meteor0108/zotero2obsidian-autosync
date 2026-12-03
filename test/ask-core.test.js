// node --test
// Tests addon/src/ask-core.js, the parts of the "Ask Claude" pane that don't need Zotero.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

vm.runInThisContext(fs.readFileSync(path.join(__dirname, "../addon/src/ask-core.js"), "utf8"));
/* global Z2OAskCore */

// ------------------------------------------------------------ Claude Code

test("args: first question starts the session, later ones resume it", () => {
	let pdf = String.raw`C:\Vault\03_Papers\etc\Kim 등 - 2025 - X.pdf`;
	let first = Z2OAskCore.args({ sessionID: "abc", resume: false, model: "", source: "pdf", pdf, hasNotes: true, editNotes: true });
	let after = flag => first[first.indexOf(flag) + 1];
	assert.equal(first[0], "-p");
	assert.deepEqual(first.slice(-2), ["--session-id", "abc"]);
	assert.ok(first.includes("--restricted"));
	assert.equal(after("--add-dir"), String.raw`C:\Vault\03_Papers\etc`);
	assert.equal(after("--tools"), "Read,Edit,Write");
	let allowed = first.slice(first.indexOf("--allowedTools") + 1, first.indexOf("--permission-prompts"));
	assert.deepEqual(allowed, ["Read", "Edit(./**)", "Write(./**)"]);
	assert.equal(after("--permission-prompts"), "none");
	assert.ok(!first.includes("--model"));
	let system = after("--system-prompt");
	assert.ok(system.includes(`The paper is the PDF at "${pdf}". Read it`));
	assert.match(system, /You may edit these notes/);

	let later = Z2OAskCore.args({ sessionID: "abc", resume: true, model: "sonnet", source: "text", pdf: "/v/x.pdf", hasNotes: true, editNotes: false });
	assert.deepEqual(later.slice(-4), ["--model", "sonnet", "--resume", "abc"]);
	assert.equal(later[later.indexOf("--tools") + 1], "Read");
	assert.equal(later[later.indexOf("--allowedTools") + 2], "--permission-prompts");
	assert.equal(later[later.indexOf("--add-dir") + 1], "/v");
	let laterSystem = later[later.indexOf("--system-prompt") + 1];
	assert.match(laterSystem, /as Zotero extracted it, is in the first message/);
	assert.match(laterSystem, /can read these notes but not change them/);

	// A PDF on its own has no notes: nothing to edit, whatever the setting
	let alone = Z2OAskCore.args({ sessionID: "abc", resume: false, model: "", source: "pdf", pdf: "/v/x.pdf", hasNotes: false, editNotes: true });
	assert.equal(alone[alone.indexOf("--tools") + 1], "Read");
	assert.doesNotMatch(alone[alone.indexOf("--system-prompt") + 1], /Zotero notes/);
	// Every argument is non-empty: an empty one is dropped when Windows builds the command line
	assert.ok(later.every(a => a.length));

	// A summary: no editing tools this time, but the conversation's system prompt stays the same
	let schema = Z2OAskCore.summarySchema(["1. 방법론"]);
	let sum = Z2OAskCore.args({ sessionID: "abc", resume: true, model: "", source: "text", pdf, hasNotes: true, editNotes: true, allowEdits: false, jsonSchema: schema });
	assert.equal(sum[sum.indexOf("--tools") + 1], "Read");
	assert.deepEqual(JSON.parse(sum[sum.indexOf("--json-schema") + 1]), schema);
	assert.match(sum[sum.indexOf("--system-prompt") + 1], /You may edit these notes/);
});

test("modelLabel", () => {
	assert.equal(Z2OAskCore.modelLabel("claude-opus-5-5"), "Opus 5.5");
	assert.equal(Z2OAskCore.modelLabel("claude-sonnet-5"), "Sonnet 5");
	assert.equal(Z2OAskCore.modelLabel("claude-haiku-4-5-20251001"), "Haiku 4.5");
	assert.equal(Z2OAskCore.modelLabel("sonnet"), "Sonnet");
	assert.equal(Z2OAskCore.modelLabel(""), "");
});

test("noteFileName: title and key, safe for a file name", () => {
	assert.equal(Z2OAskCore.noteFileName("Pass 2: 방법론 / 한계?", "AB12CD34"), "Pass 2 방법론 한계 (AB12CD34).html");
	assert.equal(Z2OAskCore.noteFileName("", "AB12CD34"), "Untitled (AB12CD34).html");
	assert.equal(Z2OAskCore.noteFileName("x".repeat(100), "K"), "x".repeat(60) + " (K).html");
	assert.equal(Z2OAskCore.noteFileName("ends with dot. ", "K"), "ends with dot (K).html");
});

test("prompt: the first question names the paper and carries the text in text mode", () => {
	assert.equal(Z2OAskCore.prompt({ question: "Why?", first: false, title: "T", text: "body" }), "Why?");
	assert.equal(Z2OAskCore.prompt({ question: "Why?", first: true, title: "Zep", text: null }), "Paper: Zep\n\nWhy?");
	assert.equal(Z2OAskCore.prompt({ question: "Why?", first: true, title: "Zep", text: " body \n" }),
		"Paper: Zep\n\n<paper>\nbody\n</paper>\n\nWhy?");
});

test("prompt: every question lists the note files, so Claude can read them without listing the folder", () => {
	let notes = ["C:\\tmp\\K\\Pass 2 (AB12CD34).html", "C:\\tmp\\K\\Idea (EF56GH78).html"];
	assert.equal(Z2OAskCore.prompt({ question: "Fix it", first: false, notes }),
		"<notes>\nThe paper's Zotero notes, as files you can read with the Read tool:\n"
		+ "- C:\\tmp\\K\\Pass 2 (AB12CD34).html\n- C:\\tmp\\K\\Idea (EF56GH78).html\n</notes>\n\nFix it");
	assert.equal(Z2OAskCore.prompt({ question: "Why?", first: true, title: "Zep", notes: [] }),
		"Paper: Zep\n\n<notes>\nThe paper has no Zotero notes yet.\n</notes>\n\nWhy?");
	assert.equal(Z2OAskCore.prompt({ question: "Why?", first: false, notes: null }), "Why?");
});

test("parseLine: the events the pane uses, as Claude Code writes them", () => {
	let ev = obj => Z2OAskCore.parseLine(JSON.stringify(obj));
	assert.deepEqual(ev({ type: "system", subtype: "init", session_id: "s1", tools: ["Read"] }), { type: "init", sessionID: "s1", model: null });
	assert.deepEqual(ev({
		type: "stream_event", parent_tool_use_id: null,
		event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "한 문장" } },
	}), { type: "text", text: "한 문장" });
	assert.deepEqual(ev({
		type: "stream_event", parent_tool_use_id: null,
		event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", name: "Read", input: {} } },
	}), { type: "tool", name: "Read" });
	assert.deepEqual(ev({
		type: "stream_event", event: { type: "content_block_start", content_block: { type: "thinking", thinking: "" } },
	}), { type: "thinking" });
	assert.equal(ev({ type: "system", subtype: "init", session_id: "s1", model: "claude-opus-5-5" }).model, "claude-opus-5-5");
	assert.deepEqual(ev({ type: "result", subtype: "success", is_error: false, result: "Answer" }),
		{ type: "result", text: "Answer", isError: false, structured: null });
	assert.deepEqual(ev({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" }),
		{ type: "result", text: "Not logged in · Please run /login", isError: true, structured: null });
	assert.deepEqual(ev({ type: "result", subtype: "error_during_execution", is_error: false }),
		{ type: "result", text: "", isError: true, structured: null });
	assert.deepEqual(ev({ type: "result", subtype: "success", is_error: false, result: "{}", structured_output: { one_line: "x" } }).structured,
		{ one_line: "x" });
	// Ignored: other deltas, whole assistant messages, subagents, junk
	assert.equal(ev({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "input_json_delta", partial_json: "{" } } }), null);
	assert.equal(ev({ type: "assistant", message: { content: [{ type: "text", text: "x" }] } }), null);
	assert.equal(ev({ type: "stream_event", parent_tool_use_id: "t1", event: { type: "content_block_delta", delta: { type: "text_delta", text: "x" } } }), null);
	assert.equal(Z2OAskCore.parseLine("not json"), null);
	assert.equal(Z2OAskCore.parseLine("42"), null);
});

test("takeLines: keeps an incomplete last line for the next chunk", () => {
	assert.deepEqual(Z2OAskCore.takeLines('{"a":1}\r\n{"b"'), { lines: ['{"a":1}'], rest: '{"b"' });
	assert.deepEqual(Z2OAskCore.takeLines("x\n\ny\n"), { lines: ["x", "y"], rest: "" });
});

// ------------------------------------------------------------ Markdown

test("blocks: headings, paragraphs, lists, quotes, code, tables, rules", () => {
	let md = [
		"## Summary",
		"First line",
		"second line",
		"",
		"- one",
		"  - inner",
		"- two",
		"  continued",
		"1. first",
		"> quoted",
		"> more",
		"```js",
		"x < y",
		"```",
		"| a | b |",
		"|---|:-:|",
		"| 1 | 2 |",
		"---",
	].join("\n");
	assert.deepEqual(Z2OAskCore.blocks(md), [
		{ type: "heading", level: 2, text: "Summary" },
		{ type: "para", text: "First line\nsecond line" },
		{ type: "list", ordered: false, items: [{ text: "one", depth: 0 }, { text: "inner", depth: 1 }, { text: "two\ncontinued", depth: 0 }] },
		{ type: "list", ordered: true, items: [{ text: "first", depth: 0 }] },
		{ type: "quote", text: "quoted\nmore" },
		{ type: "code", text: "x < y" },
		{ type: "table", rows: [["a", "b"], ["1", "2"]] },
		{ type: "hr" },
	]);
});

test("inline: code, bold, italic, links; snake_case stays text", () => {
	assert.deepEqual(Z2OAskCore.inline("a **b** *c* `d` [e](https://x.org) f_g_h"), [
		{ text: "a " }, { text: "b", bold: true }, { text: " " }, { text: "c", italic: true }, { text: " " },
		{ text: "d", code: true }, { text: " " }, { text: "e", href: "https://x.org" }, { text: " f_g_h" },
	]);
	assert.deepEqual(Z2OAskCore.inline("2 * 3 * 4"), [{ text: "2 * 3 * 4" }]);
});

// ------------------------------------------------------------ note HTML

test("toNoteHTML: an answer as Zotero note HTML, headings from h3, HTML escaped", () => {
	let md = [
		"## Method",
		"Uses **graphs** & `<edges>`.",
		"",
		"- a",
		"  - b",
		"- c",
		"",
		"| x | y |",
		"|---|---|",
		"| 1 | 2 |",
		"> quote",
		"```",
		"a < b",
		"```",
	].join("\n");
	assert.equal(Z2OAskCore.toNoteHTML(md),
		"<h4>Method</h4>"
		+ "<p>Uses <strong>graphs</strong> &amp; <code>&lt;edges&gt;</code>.</p>"
		+ "<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>"
		+ "<table><tr><th>x</th><th>y</th></tr><tr><td>1</td><td>2</td></tr></table>"
		+ "<blockquote><p>quote</p></blockquote>"
		+ "<pre>a &lt; b</pre>");
	assert.equal(Z2OAskCore.toNoteHTML("# T\nline one\nline two"), "<h3>T</h3><p>line one<br>line two</p>");
	assert.equal(Z2OAskCore.toNoteHTML("1. x\n2. [y](https://a.org/?q=\"1\")"),
		'<ol><li>x</li><li><a href="https://a.org/?q=&quot;1&quot;">y</a></li></ol>');
});

// ------------------------------------------------------------ summary into the Pass 2 note

const LABELS = {
	section: "Claude 정리", oneLine: "한 줄 요약", claims: "핵심 주장과 근거", claim: "주장", evidence: "근거",
	strength: "설득력", assumptions: "가정", explicit: "명시된 가정", implicit: "암묵적 가정", limitations: "한계와 의문",
};
const SUMMARY = {
	one_line: "Graphs <for> memory.",
	five_c: { category: "new method", context: "MemGPT", correctness: "ok", contributions: "Graphiti", clarity: "clear" },
	sections: [
		{ name: "1. 기존 방법론 및 한계", content: "- RAG is static" },
		{ name: "2. 방법론", content: "- **bi-temporal** edges" },
		{ name: "3. 실험 결과", content: "- DMR 94.8%" },
	],
	claims: [{ claim: "Beats MemGPT", evidence: "Table 1", strength: "medium" }],
	assumptions: { explicit: ["LLM extraction works"], implicit: [] },
	limitations: ["No ablation"],
};

test("summarySchema: every field required, section names fixed", () => {
	let schema = Z2OAskCore.summarySchema(["a", "b"]);
	assert.deepEqual(schema.required, ["one_line", "five_c", "sections", "claims", "assumptions", "limitations"]);
	assert.deepEqual(schema.properties.sections.items.properties.name.enum, ["a", "b"]);
	assert.equal(schema.additionalProperties, false);
	let prompt = Z2OAskCore.summaryPrompt({ sections: ["a", "b"], language: "Korean" });
	assert.match(prompt, /"a", "b"/);
	assert.match(prompt, /Write in Korean/);
	assert.match(prompt, /Contributions, quote the contributions as the paper states them, word for word/);
});

test("fillPass2: fills empty sections, keeps written ones, adds the summary section once", () => {
	let note = '<div data-schema-version="9"><h1>Pass 2</h1>'
		+ "<h2>1. 기존 방법론 및 한계</h2><p></p>"
		+ "<h2>2. 방법론</h2><p>내가 쓴 내용</p>"
		+ "<h2>3. 실험 결과</h2><p> </p></div>";
	let r = Z2OAskCore.fillPass2(note, SUMMARY, { labels: LABELS });
	assert.deepEqual(r.filled, ["1. 기존 방법론 및 한계", "3. 실험 결과"]);
	assert.deepEqual(r.kept, ["2. 방법론"]);
	assert.equal(r.added, true);
	// The summary section comes first, under the title
	assert.ok(r.html.startsWith('<div data-schema-version="9"><h1>Pass 2</h1><h2>Claude 정리</h2><h3>한 줄 요약</h3><p>Graphs &lt;for&gt; memory.</p>'));
	assert.ok(r.html.includes("</ul><h2>1. 기존 방법론 및 한계</h2><ul><li>RAG is static</li></ul><h2>2. 방법론</h2><p>내가 쓴 내용</p>"));
	assert.ok(r.html.endsWith("<h2>3. 실험 결과</h2><ul><li>DMR 94.8%</li></ul></div>"));
	assert.ok(r.html.includes("<li><strong>Category</strong>: new method</li>"));
	assert.ok(r.html.includes("<tr><td>Beats MemGPT</td><td>Table 1</td><td>medium</td></tr>"));
	assert.ok(r.html.includes("<li><strong>명시된 가정</strong><ul><li>LLM extraction works</li></ul></li></ul>"));
	assert.ok(!r.html.includes("암묵적 가정"));
	assert.ok(r.html.includes("<h3>한계와 의문</h3><ul><li>No ablation</li></ul>"));
	assert.ok(Z2OAskCore.hasSection(r.html, "Claude 정리"));

	// Again: nothing left to fill, and the summary section is there already
	let again = Z2OAskCore.fillPass2(r.html, SUMMARY, { labels: LABELS });
	assert.equal(again.html, r.html);
	assert.equal(again.added, false);
	assert.deepEqual(again.filled, []);
});

test("summaryHTML: contributions quoted as a list become a list under their label", () => {
	let data = { ...SUMMARY, five_c: { ...SUMMARY.five_c, contributions: "- We propose **X**.\n- We release Y." } };
	let html = Z2OAskCore.summaryHTML(data, LABELS);
	assert.ok(html.includes("<li><strong>Contributions</strong><ul><li>We propose <strong>X</strong>.</li><li>We release Y.</li></ul></li>"));
	assert.ok(html.includes("<li><strong>Category</strong>: new method</li>"));
});

test("fillPass2: a section with only an image counts as written; missing headers are skipped", () => {
	let note = '<h2>1. 기존 방법론 및 한계</h2><p><img data-attachment-key="ABCD1234"></p>';
	let r = Z2OAskCore.fillPass2(note, SUMMARY, { labels: LABELS });
	assert.deepEqual(r.filled, []);
	assert.deepEqual(r.kept, ["1. 기존 방법론 및 한계"]);
	assert.ok(r.html.includes("<h2>Claude 정리</h2>"));
});

// ------------------------------------------------------------ saved conversations

test("chatToJSON / chatFromJSON: a conversation survives the round trip, unfinished parts don't", () => {
	let chat = {
		sessionID: "11111111-2222-3333-4444-555555555555", sessions: ["00000000-0000-0000-0000-000000000000"],
		started: true, source: "text", pdf: "/v/x.pdf", editNotes: true, model: "claude-opus-5-5",
		proc: {}, busy: true,
		messages: [
			{ role: "user", text: "Why?", isSummary: false },
			{ role: "assistant", question: "Why?", text: "Because.", done: true, status: "writing", noteChanges: [{ kind: "updated", title: "Pass 2" }] },
			{ role: "user", text: "Summarize", isSummary: true },
			{ role: "assistant", question: "", text: "", isSummary: true, done: true, summary: { filled: ["2. 방법론"], kept: [], added: true, section: "Claude 정리", oneLine: "x" } },
			{ role: "user", text: "And?" },
			{ role: "assistant", question: "And?", text: "half", done: false },
		],
	};
	let saved = Z2OAskCore.chatToJSON(chat);
	assert.equal(saved.version, 1);
	assert.deepEqual(saved.sessions, ["00000000-0000-0000-0000-000000000000", "11111111-2222-3333-4444-555555555555"]);
	assert.equal(saved.messages.length, 4);
	assert.ok(!("proc" in saved) && !("busy" in saved));

	let back = Z2OAskCore.chatFromJSON(JSON.parse(JSON.stringify(saved)));
	assert.equal(back.sessionID, chat.sessionID);
	assert.equal(back.started, true);
	assert.equal(back.source, "text");
	assert.equal(back.model, "claude-opus-5-5");
	assert.deepEqual(back.messages[1], {
		role: "assistant", question: "Why?", text: "Because.", isSummary: false, summary: null,
		noteChanges: [{ kind: "updated", title: "Pass 2" }], error: null, stopped: false, done: true, status: null,
	});
	assert.equal(back.messages[3].summary.section, "Claude 정리");

	assert.equal(Z2OAskCore.chatFromJSON(null), null);
	assert.equal(Z2OAskCore.chatFromJSON({ version: 99, messages: [] }), null);
	assert.equal(Z2OAskCore.chatFromJSON({ version: 1, messages: [], started: true }).started, false);
});
