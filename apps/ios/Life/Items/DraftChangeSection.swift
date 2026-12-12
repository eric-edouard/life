import LifeWire
import LifeUI
import SwiftUI

/// A draft card's chat strip and what changes it: "Change something…" (his words about the whole draft) and Edit (his
/// hand edit, one row per bubble), both in the one Ask Life field (`ThreadRequests.draftEdits`), and the card's quick edits.
struct DraftChangeSection: View {
    let ask: RequestThreadItem
    let decision: RequestForOwner
    let action: ActionState<ActionProof>
    let isEditingThisDraft: Bool
    /// Answered on this screen (never Later): its controls stay in place, off.
    let isAnswered: Bool
    @Binding var tapped: String?
    /// The quick edits he tapped, kept by the screen so a redraft that replaces the card doesn't offer them again.
    @Binding var quickEdits: QuickEdits
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door

    /// The quick edits he tapped on this screen, and the one Life is working on.
    struct QuickEdits {
        var used: Set<String> = []
        var editing: String?
    }

    var body: some View {
        // The draft and what changes it read as one group: 12 pt to its chips, which flow in one right-aligned run.
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) { content }
    }

    @ViewBuilder private var content: some View {
        let delivery: DraftDelivery = ask.closed?.sent != nil ? .sent : DraftDelivery(action)
        let change = decision.change(sent: life.cards.sentChange(ask.ref))
        if let change {
            changeAbove(change)
        }
        let openChat = decision.chatPage.map { target in
            { door.open(.chatPage(ChatPagePresentation(target: target, name: decision.head?.name))) }
        }
        if let draft = DraftBlock(decision: decision, delivery: delivery, isBoxed: false, openChat: openChat) {
            draft
        }
        controls(change)
    }

    /// The chips under the draft: "Change something…" and Edit, and the card's quick edits.
    @ViewBuilder private func controls(_ change: RequestForOwner.DraftChange?) -> some View {
        // While his answer goes and once it went, the chips stay where they are, off, so nothing under the draft moves.
        let isAnswering = action.isRunning || isAnswered
        let isOpen = (ask.isAnswerable || isAnswering) && !life.cards.isQueued(ask.ref) && !isEditingThisDraft
        let canEdit = isOpen && decision.canHandEdit && change?.state != .redoing
        let canChange = isOpen && decision.canRevise && change?.state != .redoing
        let availableEdits = (decision.edits ?? []).filter {
            !quickEdits.used.contains($0) || ($0 == quickEdits.editing && life.thread.isWorking)
        }
        let edits = isOpen ? availableEdits : []
        if canEdit || canChange || !edits.isEmpty {
            let title = AskLook(decision: decision).title(fallback: ask.title)
            EditChips(edits: edits, busy: life.thread.isWorking ? quickEdits.editing : nil) { label in
                quickEdits.editing = label
                quickEdits.used.insert(label)
                _ = life.thread.ask(
                    label, screen: MainSessionScreen(open: ask.ref, tab: "thread"), tap: true,
                    matter: decision.conversationMatter)
            } more: {
                if canChange {
                    QuietChip("Change something…", isMuted: true) {
                        tapped = nil
                        life.cards.beginDraftEdit(
                            .init(ref: ask.ref, title: title, matter: decision.conversationMatter, kind: .byWords))
                    }
                    .fixedSize()
                }
                if canEdit, let words = decision.draft?.bubbleWords {
                    QuietChip(GlanceCopy.edit, symbol: "pencil", isMuted: true) {
                        tapped = nil
                        life.cards.beginDraftEdit(
                            .init(
                                ref: ask.ref, title: title, matter: decision.conversationMatter,
                                kind: .byHand(original: words), cardVersion: decision.cardVersion))
                    }
                    .fixedSize()
                }
            }
            .disabled(isAnswering)
            .opacity(isAnswering ? Metrics.Opacity.dim : 1)
            .animation(Motion.standard, value: isAnswering)
        }
    }

    /// His words over the draft, with where they stand.
    private func changeAbove(_ change: RequestForOwner.DraftChange) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.xs) {
                switch change.state {
                case .redoing: Spinner(size: .small)
                case .notChanged: EmptyView()
                case .changed: Glyph(.tick, size: 13)
                }
                Text(Self.line(of: change.state)).font(.line)
            }
            .foregroundStyle(Palette.muted)
            Text("“\(change.words)”")
                .font(.threadBody)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private static func line(of state: RequestForOwner.DraftChange.State) -> String {
        switch state {
        case .redoing: "Redoing…"
        case .notChanged: "Not changed"
        case .changed: "Changed"
        }
    }
}
