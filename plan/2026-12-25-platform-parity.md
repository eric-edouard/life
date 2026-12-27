# Platform Parity: Closing Real Mac↔Windows & iOS↔Android Gaps [DONE]

Created: 2026-12-25
Updated: 2026-12-25
Branch: t3/platform-parity-check
Thread: fb104920-3278-4614-b999-63b930b302b7

## Objective

Close the real, non-OS-impossible feature discrepancies found in the 2026-12-25 code audit across both platform pairs (**Mac ↔ Windows** and **iOS ↔ Android**), backed by the deterministic `platform-parity` gate (#5745, `scripts/gates/platform-parity.ts`) and a maintained README feature-parity grid.

Work is ordered into **3 parallelizable waves** of isolated worktree PRs (max 4 concurrent Neon builders per wave, each landing its own small PR to `main` via `tools/merge-pr.sh`).

---

## Wave 1 — Fast, High-Leverage Quick Wins (4 parallel worktrees, zero file overlap)

1. **W1-A · Android draft `"files"` send + platform-neutral copy** (`apps/android/`)
   - Verify `RequestCard.kt` / `ChatPageSends.kt` / `DraftBlock.kt` render all `draft.files` (and check whether failed photo loads in `RequestMediaGalleryView` should block Send to match iOS).
   - Add `"files"` to `DRAWN_DRAFT_FIELDS` (`cards/DraftBlock.kt:55`).
   - Sweep all 8 stale `"iPhone or Mac"` strings (`CardStanding.kt:311`, `RequestCard.kt:370`, `CardRules.kt:118,125`, `DraftReply.kt:239,254-255`, `EvidenceReads.kt:31`) to platform-neutral wording.
   - *UI rules:* read `.claude/skills/life-ui-ux-design/SKILL.md` and `.claude/rules/surfaces.md`.
   - *Proof:* unit tests for `canSend` with `files` + Kotlin compile/test (on Mac mini or hosted CI, never MacBook).
2. **W1-B · Android multi-question `life:question` + `"Something else"` handoff** (`apps/android/`)
   - Port `apps/ios/Life/Blocks/QuestionsBlock.swift` to `apps/android/.../blocks/AnswerParts.kt`: interactive 2–4 question flow (one open at a time, per-question Change, `"Something else"` composer handoff, live working state).
   - *UI rules:* read `.claude/skills/life-ui-ux-design/SKILL.md` and `.claude/rules/surfaces.md`.
   - *Proof:* unit tests for multi-question state transitions + Kotlin compile/test.
3. **W1-C · Windows quick host wins: `readClipboard` + `never-sleep` idle + `readHostComputer` shape** (`apps/server/src/host/`)
   - Wire `host-platform-windows.ts:128` `readClipboard` to `readClipboardOnWindows()` (`screen-windows.ts:56`), wrapping `ComputerClipboardRead | "failed"` → `r !== "failed" && r.kind === "text" ? r.text : ""`.
   - Implement `idleSeconds` via `bun:ffi` `GetLastInputInfo` + 32-bit `((GetTickCount() - dwTime) >>> 0) / 1000` in `power-windows.ts` (matching `job-object.ts:104`).
   - Move laptop/desktop shape detection onto `HostPlatform` (`readHostComputer`) instead of branching on `windows` in `settings-view.ts` (respects `platform-questions.test.ts`).
   - *Proof:* unit tests (`power-windows.test.ts`, `settings-view` / `host-platform-windows` tests) + `bun run lint:changed`.
4. **W1-D · Windows `life-screen still` subcommand** (`apps/windows-screen/`)
   - Add `still` to `apps/windows-screen/src/main.rs` capturing one frame via `capture.rs`, encoding JPEG with WinRT `BitmapEncoder::JpegEncoderId()` + `InMemoryRandomAccessStream` (already enabled in `Cargo.toml:25-65`, zero new crates), and emitting the binary `STILL` frame (`frame[4] === 7`) expected by `computer-screen.ts:307-320`.
   - *Proof:* Rust unit test for `STILL` framing + `cargo check` / hosted Windows build.

---

## Wave 2 — Core User-Facing Parity (4 parallel worktrees; W2-D split into Strict auth vs. tray UI)

5. **W2-A · Android Global Search** (`apps/android/`)
   - Superseded by [Search as the third tab](2026-12-27-search-tab.md) (27 Dec 2026), which ships on both phones.
   - Port `apps/ios/Life/Search/{SearchPage,SearchStore,SearchRow}.swift`: instant local people/chats/settings/thread search + remote computer search (messages, answers, spoken transcripts) + `"Ask Life"` fallback.
6. **W2-B · Android Messaging & Card UX polish** (`apps/android/`)
   - Swipe-to-reply (`messaging/MessageView.kt` matching `SwipeToReply.swift`), `EarlierDraftRow` (`cards/RequestCard.kt` / `DraftBlock.kt`), Home Widget person avatars & next-event action (`home/HomeWidget.kt`).
7. **W2-C · Windows Overview Universal Settings UI** (`apps/server/src/host/windows/overview/`, `setup-server.ts`)
   - Add Settings view/button to Windows Overview (`overview.js`, `overview-page.ts`) consuming `SettingsView` (`settings-view.ts`), matching Mac's sections, search, and edits.
8. **W2-D1 (Strict — auth/credentials) · Windows Website Sign-in (`signsInToSites: true`)** (`apps/server/src/host/site-sign-in/`, `memory/asks/sign-in-ready.ts`, `host/platform/host-platform-windows.ts`)
   - Update `canSignInNow()` in `sign-in-ready.ts:10-11` (and remove from `ASKS_THE_PLATFORM` in `platform-questions.test.ts:46`), flip `signsInToSites: true` in `host-platform-windows.ts`, and fix the 3 Windows bugs in `site-sign-in.ts`: profile `rm` retry loop (line 520, matching `sign-in-browser.ts:127-143`), `windowsHide: true` on `spawnChrome` (line 471), and `verify` using passed `windows` option instead of `hostPlatform.windows` (line 606). Requires independent Strict PR review.
9. **W2-D2 (Non-Strict UI) · Windows Tray inline messaging sign-in** (`apps/server/src/host/windows/tray.ts`, `tray.ps1`, `supervise.ts`)
   - Add inline messaging sign-in trigger to Windows tray rows matching Mac `MenuBar.swift`. *(Runs right after W2-C/W2-D1 or alongside W3 so max 4 concurrent builders holds.)*

---

## Wave 3 — Deeper Platform Capabilities & Polish

10. **W3-A (Strict — touches `host/http/server.ts`) · Windows local semantic search (`runsEmbedder`)** (`apps/server/src/host/`, `apps/voice-server/`)
    - Enable `llama-server` embedder download/lifecycle on Windows (`host-platform-windows.ts`, `processes/voice.ts`, `tray.ts` status row).
11. **W3-B · Apple Watch parity with Wear OS** (`apps/ios/Watch/`)
    - Bring `LifeWatchApp.swift` up to `WearMainActivity.kt`: waiting cards, upcoming calendar event, active agent work, and non-sensitive card answering.
12. **W3-C · Mac menu bar frozen-supervisor recovery** (`apps/mac/`)
    - Add frozen-supervisor recovery + diagnostics export when supervisor is silent >3 min (matching Windows `tray.ps1`).
13. **W3-D (`directToMain`) · README Feature Parity Grid** (`README.md`)
    - Add a concise, code-truthful Mac / Windows / iOS / Android parity grid (`✅` / `⚠️` / `❌` / `—`) reflecting the post-wave state.

---

## Explicitly Out of Scope / Deferred (Ponytail Ultra)

- **Windows Unlock from phone (`unlocksFromPhone`)** & **Windows Portrait Virtual Display (`supportsPhoneScreen`)**: require native Credential Provider DLL / IddCx virtual display driver — separate dedicated projects.
- **Windows Admin Commands (`runsAdminCommands`)**: requires UAC/elevated service security design — separate plan.
- **Android Lottie Stickers**: blocked on adding `lottie-compose` dependency (`ChatMediaViews.kt:225`).
- **Android Developer Component Gallery**: dev-only tool, low user value.
- **Inherent OS-only features**: iMessage, Apple Notes, Apple Photos, Apple Reminders, Full Disk Access, ActivityKit Live Activities, Siri App Intents, on-device iOS Library backup.

## Guardrails & Verification

- Every builder works in its own isolated `worktree`, branches off `origin/main`, runs focused unit tests + `bun run lint:changed`, and opens its own small PR.
- Every one-sided catch-up commit in Waves 1–3 includes `Parity-exempt: closing <platform> parity gap with existing <other> feature` so `scripts/gates/platform-parity.ts` passes cleanly.
- Strict PRs (`W2-D1`, `W3-A`) require an independent PR review before landing.
- Heavy builds (Swift/Xcode, Android Gradle, Rust/Windows) run on Mac mini (`mini` skill) or hosted CI, never on the owner's MacBook.

## Milestones

- [x] M01 · Land deterministic `platform-parity` gate (#5745)
- [x] M02 · Independent plan review completed & all 6 findings folded in
- [x] M03 · Wave 1 landed on `main` (W1-A #5750, W1-D #5751, W1-C #5752, W1-B #5753)
- [x] M04 · Wave 2 landed on `main` (W2-D1 #5755, W2-D2 #5756, W2-C #5757, W2-A #5758, W2-B #5760)
- [x] M05 · Wave 3 + README parity grid landed on `main` (W3-C #5761, W3-B #5762, W3-A #5763, W3-D README)
