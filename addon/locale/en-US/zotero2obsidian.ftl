zotero2obsidian-menu-sync =
    .label = Sync to Obsidian
zotero2obsidian-menu-sync-items =
    .label = Sync to Obsidian Again (Overwrite Obsidian Edits)
sync-overwrite-title = Overwrite Obsidian Edits
sync-overwrite-confirm = { $count ->
        [one] A section edited in Obsidian will be replaced with the Zotero note. Continue?
       *[other] { $count } sections edited in Obsidian will be replaced with the Zotero note. Continue?
    }

## Preferences

z2o-pref-vault-title = Obsidian vault
z2o-pref-vault = Vault folder:
z2o-pref-browse =
    .label = Browse…
z2o-pref-browse-title = Choose the Obsidian vault folder
z2o-pref-papers = Paper notes folder:
z2o-pref-template = Note template:
z2o-pref-images = Image folder:
z2o-pref-images-input =
    .placeholder = Empty: zotero/ inside the vault's attachment folder
z2o-pref-paths-help = Folders and the template are paths inside the vault. If the template file doesn't exist, the default template is created there.

z2o-pref-pass2-title = Pass 2 notes
z2o-pref-sections = Sections to bring over (one per line):
z2o-pref-sections-help = The h2 headings of the Zotero Pass 2 note must match the headers of the vault note template exactly.
z2o-pref-auto-pass2 =
    .label = Create a Pass 2 note when a paper is added or its PDF is opened, if it has none (Better Notes)
z2o-pref-pass2-template = Better Notes template name:
z2o-status-bn-found = Better Notes found. If it has no template with this name, one is added when Zotero starts.
z2o-status-bn-missing = Better Notes is not installed, so Pass 2 notes aren't created automatically.

z2o-pref-auto-title = Automatic sync
z2o-pref-auto-sync =
    .label = Bring changes in Zotero to the vault within seconds
z2o-pref-move-notes =
    .label = When a paper changes collection, move its note to that collection's folder
z2o-pref-move-pdfs =
    .label = When a paper changes collection, move its PDF too, with ZotMoov
z2o-status-zotmoov-ready = ZotMoov found. Only PDFs inside the ZotMoov folder are moved.
z2o-status-zotmoov-no-subdirs = Turn on the "move" behavior and subdirectories (a folder per collection) in ZotMoov's settings to have PDFs moved.
z2o-status-zotmoov-missing = ZotMoov is not installed, so PDFs aren't moved.

z2o-pref-shortcut-title = Shortcut
z2o-pref-add-to-note-shortcut = Add to Note:
z2o-pref-add-to-note-help = In the PDF reader, drag over text (or select annotations) and press this to put it in the note open in the right pane (same as Add to Note in the popup over the text, or right-click → Add to Note). For example Ctrl+E or Alt+N. Leave empty to turn it off.
add-to-note-no-note = Open a note in the right pane first.

z2o-pref-ask-title = Ask Claude
z2o-pref-ask-help = The "Ask Claude" section in the right pane answers questions about the paper. It runs Claude Code on this computer, so it uses your own Claude login and plan: install Claude Code and log in once in a terminal (run claude).
z2o-pref-claude-path = Claude Code:
z2o-pref-claude-path-input =
    .placeholder = Empty: find it automatically
z2o-pref-claude-check =
    .label = Check
z2o-status-claude-checking = Checking Claude Code…
z2o-status-claude-missing = Claude Code not found. Install it (https://claude.com/claude-code) or enter the path to claude.
z2o-status-claude-error = Found { $path }, but it couldn't be run: { $message }
z2o-status-claude-logged-out = Found { $path }, but it isn't logged in. Run claude in a terminal and log in.
z2o-status-claude-ready = Ready: { $path } (logged in, { $plan })
z2o-pref-ask-model = Model:
z2o-pref-ask-model-default =
    .label = Claude Code's default
z2o-pref-chats = Saved conversations: { $count }
z2o-pref-chats-delete =
    .label = Delete all
z2o-pref-chats-delete-title = Delete all conversations
z2o-pref-chats-delete-confirm = Delete every saved conversation, and Claude Code's copies of them? This can't be undone.
z2o-pref-auto-summary =
    .label = The first time a paper's PDF is opened, summarize it along the note template into its Pass 2 note
z2o-pref-ask-edit-notes =
    .label = Let Claude edit the paper's Zotero notes and add new ones when you ask (it can always read them)

z2o-pref-run-title = Run now
z2o-pref-preview =
    .label = Preview
z2o-pref-sync =
    .label = Sync now
z2o-pref-log = Recent log
z2o-pref-log-preview = Preview (nothing was written)
z2o-pref-log-sync = Sync result

## Sync log

log-no-vault = No vault folder set. Choose one in Zotero settings → Zotero2Obsidian Autosync.
log-vault-missing = The vault folder doesn't exist: { $path }
log-template-copied = No template found, so the default template was created: { $path }
log-template-would-copy = No template found; the default template would be created: { $path }
log-template-invalid = The template has no properties between --- lines at the top: { $path }
log-no-header = ! [{ $note }] no '{ $section }' header, skipped
log-hand-written = ! [{ $note }] text written by hand under '{ $section }', Zotero content not added
log-edited = ! [{ $note }] '{ $section }' was edited in Obsidian, Zotero changes not added — to add them, right-click the paper in Zotero → Sync to Obsidian Again
log-overwritten = ~ [{ $note }] sections edited in Obsidian replaced with the Zotero note: { $sections }
log-image-missing = ! [{ $paper }] image file missing: { $path }
log-ambiguous = ? '{ $title }' ({ $year }) — several candidate notes, skipped: { $candidates }
log-claimed-twice = ? '{ $note }' matches more than one Zotero item ({ $first }, { $second }) — the second was skipped
log-move-blocked = ? '{ $note }.md' was not moved to { $folder }/ because a note with that name is already there
log-updated = ~ updated  { $path }
log-linked = ~ linked  { $path }
log-moved = > moved  { $from } → { $to }
log-name-taken = ? '{ $file }' already exists and looks like a different paper, not created ({ $title })
log-created = + created  { $path }
log-other-sections = ! [{ $paper }] Pass 2 sections not in the template were not brought over: { $sections }
log-summary = Done: { $created } new notes, { $updated } updated ({ $papers } papers in Zotero)
log-summary-dry = Preview: { $created } new notes, { $updated } updated ({ $papers } papers in Zotero) — nothing written
log-error = Error: { $message }

## Text written into notes

note-image-missing = image: see the Zotero note

## Ask Claude pane

z2o-ask-header =
    .label = Ask Claude
z2o-ask-sidenav =
    .tooltiptext = Ask Claude
ask-dock-title = Ask Claude
ask-input-placeholder = Ask about this paper…
ask-send = Ask (Enter)
ask-stop = Stop
ask-delete = Delete
ask-delete-tooltip = Delete this PDF's conversation and start afresh
ask-delete-title = Delete conversation
ask-delete-confirm = Delete the conversation about this PDF? Claude Code's copy of it is deleted too. This can't be undone.
ask-empty = Ask anything about this paper
ask-chip-contribution = What's the key contribution?
ask-chip-method = Explain the method simply
ask-chip-results = Summarize the results
ask-chip-limits = What are the limitations?
ask-no-pdf = This item has no PDF.
ask-no-pdf-tab = Open a PDF to ask about it.
ask-pdf-moved = The PDF moved to another folder. Start a new chat.
ask-status-starting = Starting Claude Code
ask-status-reading = Looking at the PDF
ask-status-thinking = Thinking
ask-status-writing = Answering
ask-status-summary = Summarizing along the note template
ask-stopped = Stopped.
ask-note-updated = ✎ Note changed: { $title }
ask-note-created = ✎ Note added: { $title }
ask-note-conflict = Not saved: { $title } was changed in Zotero meanwhile
ask-add-to-note = Add to note
ask-copy = Copy
ask-copied = Copied
ask-no-claude = Claude Code not found. See Zotero settings → Zotero2Obsidian Autosync → Ask Claude.
ask-file-missing = The PDF file isn't on this computer.

## Summary along the note template

ask-summary-button = Summarize
ask-summary-tooltip = Summarize the paper along the note template into its Pass 2 note
ask-summary-request = Summarize along the note template
ask-summary-auto = First time this paper is opened: summarizing along the note template
ask-summary-done = Summary added to the Pass 2 note
ask-summary-filled = Filled: { $sections }
ask-summary-kept = Left as you wrote them: { $sections }
ask-summary-added = Added the "{ $section }" section (one-line summary, 5C, key claims, assumptions, limitations)
ask-summary-exists = The note already has a "{ $section }" section, so it was left as it is
ask-summary-failed = Claude's summary didn't come back in the expected form. Try again.
ask-summary-no-paper = This PDF isn't attached to a paper, so it has no Pass 2 note.
ask-summary-section = Claude summary
ask-summary-one-line = One-line summary
ask-summary-claims = Main claims and evidence
ask-summary-claim = Claim
ask-summary-evidence = Evidence (Fig/Table/§)
ask-summary-strength = How convincing
ask-summary-assumptions = Stated and implicit assumptions
ask-summary-explicit = Stated
ask-summary-implicit = Implicit
ask-summary-limitations = Limitations and questions
