import LifeConnector
import SwiftUI

/// A draft card's chat strip and what changes it: "Change something…" (his words, `revising`), the Edit chip (his hand
/// edit in the persistent field) and the card's quick edits.
struct DraftChangeSection: View {
    let ask: ThreadAsk
    let check: Check
    let action: ActionState<ActionProof>
    let isEditingThisDraft: Bool
    /// Answered on this screen (never Later): its controls stay in place, off.
    let isAnswered: Bool
    /// His change on its way, until Life's card carries it as `revision`.
    @Binding var sentChange: String?
    @Binding var tapped: String?
    /// The quick edits he tapped, kept by the screen so a redraft that replaces the card doesn't offer them again.
    @Binding var quickEdits: QuickEdits
    @Environment(LifeStore.self) private var life

    @State private var isAskingChange = false
    @State private var changeWords = ""

    /// The quick edits he tapped on this screen, and the one Life is working on.
    struct QuickEdits {
        var used: Set<String> = []
        var editing: String?
    }

    var body: some View {
        // The draft and what changes it read as one group: 12 pt to its chips, 8 pt between their rows.
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) { content }
            // A card that replaced this one starts with the field closed.
            .onChange(of: ask.ref) { (isAskingChange, changeWords) = (false, "") }
    }

    @ViewBuilder private var content: some View {
        let delivery: DraftDelivery = ask.closed?.sent != nil ? .sent : DraftDelivery(action)
        let change = check.change(sent: sentChange)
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

    /// The chips under the draft: "Change something…" and Edit, its field once open, and the card's quick edits.
    @ViewBuilder private func controls(_ change: Check.DraftChange?) -> some View {
        // While his answer goes and once it went, the chips stay where they are, off, so nothing under the draft moves.
        let isAnswering = action.isRunning || isAnswered
        let isOpen = (ask.isAnswerable || isAnswering) && !life.asks.isQueued(ask.ref) && !isEditingThisDraft
        let canEdit = isOpen && check.canHandEdit && change?.state != .redoing
        let canChange = isOpen && check.canRevise && change?.state != .redoing && !isAskingChange
        if canEdit || canChange {
            HStack(spacing: Metrics.Spacing.s) {
                if canChange {
                    QuietChip("Change something…", isMuted: true) { isAskingChange = true }
                }
                if canEdit, let text = check.draft?.text {
                    let title = AskLook(check: check).title(fallback: ask.title)
                    QuietChip("Edit", symbol: "pencil", isMuted: true) {
                        tapped = nil
                        life.asks.beginDraftEdit(
                            .init(ref: ask.ref, title: title, matter: check.conversationMatter, originalText: text))
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .disabled(isAnswering)
            .opacity(isAnswering ? Metrics.Opacity.dim : 1)
            .animation(Motion.standard, value: isAnswering)
        }
        if isAskingChange, isOpen, !isAnswering {
            VStack(alignment: .trailing, spacing: Metrics.Spacing.xs) {
                DictationField(
                    prompt: "What should change?", text: $changeWords, axis: .vertical,
                    send: sendChange)
                Button("Cancel") { (isAskingChange, changeWords) = (false, "") }
                    .buttonStyle(.pill(.quiet, size: .compact))
            }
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
    private func changeAbove(_ change: Check.DraftChange) -> some View {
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

    private static func line(of state: Check.DraftChange.State) -> String {
        switch state {
        case .redoing: "Redoing…"
        case .notChanged: "Not changed"
        case .changed: "Changed"
        }
    }

    private func sendChange() {
        let words = changeWords.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        (changeWords, isAskingChange, sentChange, tapped) = ("", false, words, nil)
        let target = life.pairedLife
        Task {
            await life.answer(.revising(ask.ref, words), for: target, queueIfOutOfReach: true)
            sentChange = nil
        }
    }
}
