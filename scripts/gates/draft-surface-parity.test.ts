import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

const readIOS = (rel: string) =>
  readFileSync(join(LIFE_CODE_DIR, "apps/ios", rel), "utf8");

test("outgoing chat drafts share one chat-native stack across chat, card, matter and notification", () => {
  const draftView = readIOS("LifeUI/Draft/DraftView.swift");
  const draftBubble = readIOS("LifeUI/Draft/DraftBubble.swift");

  // One shared outgoing container: trailing-aligned, chat run rhythm (2 pt optical), full trailing width.
  expect(draftBubble).toContain(
    "struct OutgoingDraftStack<Content: View>: View"
  );
  expect(draftBubble).toContain(
    "VStack(alignment: .trailing, spacing: Metrics.Spacing.optical)"
  );
  expect(draftBubble).toContain(
    ".frame(maxWidth: .infinity, alignment: .trailing)"
  );

  // DraftView composes recent context separately from the shared outgoing stack (never branching outgoing spacing on isOnHisSide).
  expect(draftView).toContain("OutgoingDraftStack(note: shownNote)");
  expect(draftView).toContain(
    ".padding(.top, recentLines.isEmpty ? Metrics.Spacing.zero : Metrics.Spacing.row)"
  );
  expect(draftView).not.toContain(
    "spacing: isOnHisSide ? Metrics.Spacing.optical : Metrics.Spacing.compact"
  );
  expect(draftView).toContain("DraftContextEnd.self");
});

test("quoted, reaction and multi-part outgoing drafts obey chat-native width, hugging and run-corner rules", () => {
  const draftView = readIOS("LifeUI/Draft/DraftView.swift");
  const draftBubble = readIOS("LifeUI/Draft/DraftBubble.swift");
  const messageBubble = readIOS("LifeUI/Chat/MessageBubble.swift");

  expect(messageBubble).toContain("public struct BubbleHuggingColumn: Layout");
  expect(messageBubble).toContain("min(width, cap) * 0.72");

  expect(draftView).toContain(
    "AnyLayout(BubbleHuggingColumn(spacing: Metrics.Spacing.xs))"
  );
  expect(draftView).toContain(
    ".padding(.leading, look.hasQuoteBar ? Metrics.Spacing.tight : Metrics.Spacing.zero)"
  );
  // Reaction drafts stay bounded to the chat bubble width column.
  expect(draftView).toMatch(
    /if let reaction = draft\.reaction, let quoted = draft\.quoted[\s\S]*?\.messageSide\(isMine: true\)/
  );
  // Multi-part drafts (files + text bubbles) share run-edge corner computation.
  expect(draftBubble).toContain("struct DraftRunLayout: Equatable, Sendable");
  expect(draftView).toContain("let run = DraftRunLayout(");
  expect(draftView).toContain("isFirstOfRun: run.isFirst(at:");
  expect(draftView).toContain("isLastOfRun: run.isLast(at:");
});

test("request header uses progressive disclosure without duplicating See full chat, and preserves Duo, mail, notification and checks", () => {
  const draftView = readIOS("LifeUI/Draft/DraftView.swift");

  expect(draftView).toContain(
    "Button(PhoneCopy.seeFullChat) { openChat(opening?.namespace != nil ? fullID : nil) }"
  );
  expect(draftView).toContain("open(url)");
  expect(draftView).toMatch(
    /ScrollView \{ chat \}\s*\.defaultScrollAnchor\(\.bottom\)/
  );
  expect(draftView).toContain("public enum Section: Sendable");
  expect(draftView).toContain("if draft.isMail");
  expect(draftView).toContain(
    "Text(check).font(.line).foregroundStyle(Palette.flag)"
  );
  // No redundant Menu repeating See full chat beside the See full chat button.
  expect(draftView).not.toContain(
    "Label {\n                            Text(PhoneCopy.seeFullChat)"
  );
});

test("DraftAnswerBar shares primary glass controls across surfaces and discloses secondary request actions only on card/matter", () => {
  const bar = readIOS("Life/Items/DraftAnswerBar.swift");
  const pill = readIOS("Life/DesignSystem/DraftPill.swift");

  expect(bar).toContain("ForEach(row.controls, id: \\.self)");
  expect(bar).toContain(".buttonStyle(DraftPill(");
  expect(pill).toContain(
    ".glassEffect(glass.interactive(isEnabled), in: .capsule)"
  );
  expect(bar).toContain(
    "guard context == .card || context == .matter else { return false }"
  );
  expect(bar).toContain("AID.askAnswer(ref, option.id)");
  expect(bar).toContain("AID.draftEdit(ref)");
  expect(bar).toContain("AID.draftChange(ref)");
  expect(bar).toContain("AID.draftMore(ref)");
});
