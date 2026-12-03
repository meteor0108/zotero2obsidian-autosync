zotero2obsidian-menu-sync =
    .label = Obsidian으로 동기화
zotero2obsidian-menu-sync-items =
    .label = Obsidian 노트 다시 동기화 (Obsidian 수정 덮어쓰기)
sync-overwrite-title = Obsidian 수정 덮어쓰기
sync-overwrite-confirm = Obsidian에서 고친 섹션 { $count }개가 Zotero 노트 내용으로 바뀝니다. 계속할까요?

## 설정 창

z2o-pref-vault-title = Obsidian 볼트
z2o-pref-vault = 볼트 폴더:
z2o-pref-browse =
    .label = 찾아보기…
z2o-pref-browse-title = Obsidian 볼트 폴더 선택
z2o-pref-papers = 논문 노트 폴더:
z2o-pref-template = 노트 템플릿:
z2o-pref-images = 그림 폴더:
z2o-pref-images-input =
    .placeholder = 비우면 볼트의 첨부 파일 폴더 아래 zotero
z2o-pref-paths-help = 폴더와 템플릿은 볼트 안의 경로입니다. 템플릿 파일이 없으면 기본 템플릿을 그 자리에 만듭니다.

z2o-pref-pass2-title = Pass 2 노트
z2o-pref-sections = 가져올 섹션 (한 줄에 하나):
z2o-pref-sections-help = Zotero Pass 2 노트의 h2 제목과 볼트 노트 템플릿의 헤더 이름이 글자까지 같아야 합니다.
z2o-pref-auto-pass2 =
    .label = 논문을 추가하거나 PDF를 열 때 Pass 2 노트가 없으면 만들기 (Better Notes)
z2o-pref-pass2-template = Better Notes 템플릿 이름:
z2o-status-bn-found = Better Notes를 찾았습니다. 이 이름의 템플릿이 없으면 Zotero를 켤 때 등록합니다.
z2o-status-bn-missing = Better Notes가 설치되어 있지 않아 Pass 2 노트를 자동으로 만들지 않습니다.

z2o-pref-auto-title = 자동 동기화
z2o-pref-auto-sync =
    .label = Zotero에서 바뀐 내용을 몇 초 안에 볼트에 반영하기
z2o-pref-move-notes =
    .label = 논문의 컬렉션이 바뀌면 노트도 그 컬렉션 폴더로 옮기기
z2o-pref-move-pdfs =
    .label = 논문의 컬렉션이 바뀌면 PDF도 ZotMoov로 옮기기
z2o-status-zotmoov-ready = ZotMoov를 찾았습니다. ZotMoov 폴더 안에 있는 PDF만 옮깁니다.
z2o-status-zotmoov-no-subdirs = ZotMoov 설정에서 "move" 방식과 하위 폴더(컬렉션별 폴더)를 켜야 PDF를 옮깁니다.
z2o-status-zotmoov-missing = ZotMoov가 설치되어 있지 않아 PDF는 옮기지 않습니다.

z2o-pref-shortcut-title = 단축키
z2o-pref-add-to-note-shortcut = 노트에 추가:
z2o-pref-add-to-note-help = PDF 리더에서 텍스트를 드래그하거나 주석을 선택하고 누르면 오른쪽 창에 열린 노트에 들어갑니다 (선택 위 팝업의 노트에 추가, 주석 우클릭 → 노트에 추가와 같음). 예: Ctrl+E, Alt+N. 비우면 끕니다.
add-to-note-no-note = 오른쪽 창에서 노트를 먼저 여세요.

z2o-pref-ask-title = Claude에게 질문
z2o-pref-ask-help = 오른쪽 창의 "Claude에게 질문" 섹션에서 논문에 대해 물어볼 수 있습니다. 이 컴퓨터의 Claude Code를 실행하므로 내 Claude 로그인과 요금제를 씁니다. Claude Code를 설치하고 터미널에서 한 번 로그인하세요 (claude 실행).
z2o-pref-claude-path = Claude Code:
z2o-pref-claude-path-input =
    .placeholder = 비우면 자동으로 찾음
z2o-pref-claude-check =
    .label = 확인
z2o-status-claude-checking = Claude Code 확인 중…
z2o-status-claude-missing = Claude Code를 찾지 못했습니다. 설치하거나 (https://claude.com/claude-code) claude 경로를 입력하세요.
z2o-status-claude-error = { $path }를 찾았지만 실행하지 못했습니다: { $message }
z2o-status-claude-logged-out = { $path }를 찾았지만 로그인되어 있지 않습니다. 터미널에서 claude를 실행해 로그인하세요.
z2o-status-claude-ready = 준비됨: { $path } (로그인됨, { $plan })
z2o-pref-ask-model = 모델:
z2o-pref-ask-model-default =
    .label = Claude Code 기본값
z2o-pref-chats = 저장된 대화: { $count }개
z2o-pref-chats-delete =
    .label = 모두 삭제
z2o-pref-chats-delete-title = 대화 모두 삭제
z2o-pref-chats-delete-confirm = 저장된 대화를 모두 삭제할까요? Claude Code에 남은 기록도 함께 지워지고, 되돌릴 수 없습니다.
z2o-pref-auto-summary =
    .label = 논문 PDF를 처음 열 때 노트 템플릿 항목대로 정리해 Pass 2 노트에 넣기
z2o-pref-ask-edit-notes =
    .label = 요청하면 Claude가 이 논문의 Zotero 노트를 고치거나 새로 만들 수 있게 하기 (읽기는 항상 가능)

z2o-pref-run-title = 지금 실행
z2o-pref-preview =
    .label = 미리보기
z2o-pref-sync =
    .label = 지금 동기화
z2o-pref-log = 최근 기록
z2o-pref-log-preview = 미리보기 결과 (아무것도 쓰지 않음)
z2o-pref-log-sync = 동기화 결과

## 동기화 기록

log-no-vault = 볼트 폴더가 정해지지 않았습니다. Zotero 설정 → Zotero2Obsidian Autosync에서 정하세요.
log-vault-missing = 볼트 폴더가 없습니다: { $path }
log-template-copied = 템플릿이 없어 기본 템플릿을 만들었습니다: { $path }
log-template-would-copy = 템플릿이 없어 기본 템플릿을 만들 예정입니다: { $path }
log-template-invalid = 템플릿 맨 위에 ---로 감싼 속성이 없습니다: { $path }
log-no-header = ! [{ $note }] '{ $section }' 헤더가 없어 건너뜀
log-hand-written = ! [{ $note }] '{ $section }' 밑에 직접 쓴 내용이 있어 Zotero 내용을 넣지 않음
log-edited = ! [{ $note }] '{ $section }'을 Obsidian에서 고쳐서 Zotero 변경을 넣지 않음 — 넣으려면 Zotero에서 논문 우클릭 → Obsidian 노트 다시 동기화
log-overwritten = ~ [{ $note }] Obsidian에서 고친 섹션을 Zotero 내용으로 바꿈: { $sections }
log-image-missing = ! [{ $paper }] 그림 파일 없음: { $path }
log-ambiguous = ? '{ $title }' ({ $year }) — 후보가 여럿이라 건너뜀: { $candidates }
log-claimed-twice = ? '{ $note }'에 Zotero 아이템이 둘 이상 짝지어짐 ({ $first }, { $second }) — 두 번째는 건너뜀
log-move-blocked = ? '{ $note }.md'를 { $folder }/로 옮기려 했지만 같은 이름의 노트가 있어 그대로 둠
log-updated = ~ 갱신  { $path }
log-linked = ~ 연결  { $path }
log-moved = > 이동  { $from } → { $to }
log-name-taken = ? '{ $file }'가 이미 있는데 다른 논문으로 보여 만들지 않음 ({ $title })
log-created = + 생성  { $path }
log-other-sections = ! [{ $paper }] 템플릿에 없는 Pass 2 섹션은 옮기지 않음: { $sections }
log-summary = 완료: 새 노트 { $created }편, 갱신 { $updated }편 (Zotero 논문 { $papers }편)
log-summary-dry = 미리보기: 새 노트 { $created }편, 갱신 { $updated }편 (Zotero 논문 { $papers }편) — 아무것도 쓰지 않음
log-error = 오류: { $message }

## 노트에 들어가는 글

note-image-missing = 그림: Zotero 노트에서 확인

## Claude에게 질문 섹션

z2o-ask-header =
    .label = Claude에게 질문
z2o-ask-sidenav =
    .tooltiptext = Claude에게 질문
ask-dock-title = Claude에게 질문
ask-input-placeholder = 이 논문에 대해 물어보세요…
ask-send = 질문 (Enter)
ask-stop = 멈춤
ask-delete = 삭제
ask-delete-tooltip = 이 PDF의 대화를 지우고 새로 시작
ask-delete-title = 대화 삭제
ask-delete-confirm = 이 PDF에 대한 대화를 삭제할까요? Claude Code에 남은 기록도 함께 지워지고, 되돌릴 수 없습니다.
ask-empty = 이 논문에 대해 무엇이든 물어보세요
ask-chip-contribution = 핵심 기여가 뭐야?
ask-chip-method = 방법을 쉽게 설명해 줘
ask-chip-results = 실험 결과를 요약해 줘
ask-chip-limits = 한계는 뭐야?
ask-no-pdf = 이 항목에는 PDF가 없습니다.
ask-no-pdf-tab = PDF를 열면 그 논문에 대해 물어볼 수 있습니다.
ask-pdf-moved = PDF가 다른 폴더로 옮겨졌습니다. 새 대화를 시작하세요.
ask-status-starting = Claude Code 시작 중
ask-status-reading = PDF 보는 중
ask-status-thinking = 생각하는 중
ask-status-writing = 답변 중
ask-status-summary = 노트 템플릿대로 정리하는 중
ask-stopped = 멈췄습니다.
ask-note-updated = ✎ 노트 수정됨: { $title }
ask-note-created = ✎ 노트 추가됨: { $title }
ask-note-conflict = 저장 안 함: 그사이 Zotero에서 { $title } 노트가 바뀌었습니다
ask-add-to-note = 노트에 추가
ask-copy = 복사
ask-copied = 복사됨
ask-no-claude = Claude Code를 찾지 못했습니다. Zotero 설정 → Zotero2Obsidian Autosync → Claude에게 질문을 확인하세요.
ask-file-missing = 이 컴퓨터에 PDF 파일이 없습니다.

## 노트 템플릿대로 정리

ask-summary-button = 정리
ask-summary-tooltip = 노트 템플릿 항목대로 정리해 Pass 2 노트에 넣기
ask-summary-request = 노트 템플릿대로 정리해 줘
ask-summary-auto = 처음 연 논문이라 노트 템플릿대로 정리합니다
ask-summary-done = Pass 2 노트에 정리했습니다
ask-summary-filled = 채움: { $sections }
ask-summary-kept = 직접 쓴 내용이 있어 그대로 둠: { $sections }
ask-summary-added = "{ $section }" 섹션 추가 (한 줄 요약, 5C, 핵심 주장, 가정, 한계)
ask-summary-exists = 이미 "{ $section }" 섹션이 있어 그대로 두었습니다
ask-summary-failed = Claude의 정리가 예상한 형식으로 오지 않았습니다. 다시 시도해 주세요.
ask-summary-no-paper = 이 PDF는 논문 항목에 붙어 있지 않아 Pass 2 노트가 없습니다.
ask-summary-section = Claude 정리
ask-summary-one-line = 한 줄 요약
ask-summary-claims = 핵심 주장과 근거
ask-summary-claim = 주장
ask-summary-evidence = 근거 (Fig/Table/§)
ask-summary-strength = 설득력
ask-summary-assumptions = 가정
ask-summary-explicit = 명시된 가정
ask-summary-implicit = 암묵적 가정
ask-summary-limitations = 한계와 의문
