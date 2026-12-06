import LifeConnector
import SwiftUI

/// A draft card's chat strip and what changes it: "Change something…" (his words) and Edit (his hand edit), both in the
/// one Ask Life field (`ThreadAsks.draftEdit`), and the card's quick edits.
struct DraftChangeSection: View {
    let ask: ThreadAsk
    let check: Decision
    let action: ActionState<ActionProof>
    let isEditingThisDraft: Bool
    /// Answered on this screen (never Later): its controls stay in place, off.
    let isAnswered: Bool
    @Binding var tapped: String?
    /// The quick edits he tapped, kept by the screen so a redraft that replaces the card doesn't offer them again.
    @Binding var quickEdits: QuickEdits
    @Environment(LifeStore.self) private var life

    /// The quick edits he tapped on this screen, and the one Life is working on.
    struct QuickEdits {
        var used: Set<String> = []
        var editing: String?
    }

    var body: some View {
        // The draft and what changes it read as one group: 12 pt to its chips, 8 pt between their rows.
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) { content }
    }


    @ViewBuilder private var content: some View {
        let delivery: DraftDelivery = ask.closed?.sent != nil ? .sent : DraftDelivery(action)
        let change = check.change(sent: life.asks.sentChange(ask.ref))
        if let change {
            changeAbove(change)
        }
        if let draft = DraftBlock(check: check, delivery: delivery, isBoxed: false) {
            draft
        }
        Group(subviews: controls(change)) { rows in
            if !rows.isEmpty {
                VStack(alignment: .trailing, spacing: Metrics.Spacing.s) { rows }
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
    }

    /// The chips under the draft: "Change something…" and Edit, and the card's quick edits.
    @ViewBuilder private func controls(_ change: Decision.DraftChange?) -> some View {
        // While his answer goes and once it went, the chips stay where they are, off, so nothing under the draft moves.
        let isAnswering = action.isRunning || isAnswered
        let isOpen = (ask.isAnswerable || isAnswering) && !life.asks.isQueued(ask.ref) && !isEditingThisDraft
        let canEdit = isOpen && check.canHandEdit && change?.state != .redoing
        let canChange = isOpen && check.canRevise && change?.state != .redoing
        if canEdit || canChange {
            let title = AskLook(check: check).title(fallback: ask.title)
            HStack(spacing: Metrics.Spacing.s) {
                if canChange {
                    QuietChip("Change something…", isMuted: true) {
                        tapped = nil
                        life.asks.beginDraftEdit(
                            .init(ref: ask.ref, title: title, matter: check.conversationMatter, kind: .byWords))
                    }
                }
                if canEdit, let text = check.draft?.text {
                    QuietChip("Edit", symbol: "pencil", isMuted: true) {
                        tapped = nil
                        life.asks.beginDraftEdit(
                            .init(
                                ref: ask.ref, title: title, matter: check.conversationMatter,
                                kind: .byHand(originalText: text)))
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .disabled(isAnswering)
            .opacity(isAnswering ? Metrics.Opacity.dim : 1)
            .animation(Motion.standard, value: isAnswering)
        }

        let availableEdits = (check.edits ?? []).filter {
            !quickEdits.used.contains($0) || ($0 == quickEdits.editing && life.thread.isWorking)
        }
        if isOpen, !availableEdits.isEmpty {
            EditChips(edits: availableEdits, busy: life.thread.isWorking ? quickEdits.editing : nil) { label in
                quickEdits.editing = label
                quickEdits.used.insert(label)
                _ = life.thread.ask(
                    label, screen: MainSessionScreen(open: ask.ref, tab: "thread"), tap: true,
                    matter: check.conversationMatter)
            }
            .disabled(isAnswering)
            .opacity(isAnswering ? Metrics.Opacity.dim : 1)
        }
    }

    /// His words over the draft, with where they stand.
    private func changeAbove(_ change: Decision.DraftChange) -> some View {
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

    private static func line(of state: Decision.DraftChange.State) -> String {
        switch state {
        case .redoing: "Redoing…"
        case .notChanged: "Not changed"
        case .changed: "Changed"
        }
    }
}
