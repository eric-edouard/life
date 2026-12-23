import LifeWire
import LifeUI
import SwiftUI

/// The one bar over the field (§10.5): what his next Send answers or changes, with × to drop it. Replying to a
/// message (who, then its words), editing his sent message (its original, muted; the field holds the new words), editing
/// one message of a card's draft (one line: the message itself is in front of him) or changing the draft. One bar for all of them, never a bar per kind.
struct FieldBar: View {
    enum Kind: Equatable {
        case replying(to: String, quote: String)
        case editingMessage(original: String)
        /// He rewrites message `message` (from 1) of a draft's `of` himself.
        case editingDraft(message: Int, of: Int)
        /// He says what to change; Life redrafts.
        case changingDraft(title: String)
    }

    private static let quotePreviewLines: Int = 2

    let kind: Kind
    /// Another answer runs on the same card: Send waits.
    var isBusy = false
    let cancel: () -> Void

    private var heading: String {
        if isWaiting { return "Another answer is running…" }
        return switch kind {
        case .replying(let name, _): "Replying to \(name)"
        case .editingMessage: "Editing message"
        case .editingDraft(_, of: 1): "Editing the draft"
        case .editingDraft(let message, let count): "Editing message \(message) of \(count)"
        case .changingDraft: "Revising draft · only tells Life"
        }
    }

    /// A message he rewrites is in front of him, whatever its last save is doing.
    private var isWaiting: Bool { if case .editingDraft = kind { false } else { isBusy } }

    private var cancelLabel: String {
        switch kind {
        case .replying: "Cancel reply"
        case .editingMessage, .editingDraft: "Cancel edit"
        case .changingDraft: "Cancel change"
        }
    }

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                Text(heading).font(.metaStrong).foregroundStyle(isWaiting ? Palette.flag : Palette.muted)
                switch kind {
                case .replying(_, let words), .editingMessage(let words):
                    Text(words).font(.line).foregroundStyle(Palette.muted).accessibleLineLimit(
                        Self.quotePreviewLines, accessibility: Metrics.messagePreviewLines)
                case .changingDraft(let title):
                    Text(title).font(.bodyStrong).accessibleLineLimit()
                case .editingDraft: EmptyView()
                }
            }
            Spacer(minLength: 0)
            Button(action: cancel) {
                Glyph(.close, size: 16).foregroundStyle(Palette.fg).frame(
                    width: Metrics.cancelDisc, height: Metrics.cancelDisc
                )
                .background(Palette.tint, in: .circle)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).contentShape(.rect)
            }
            .buttonStyle(.plain).accessibilityLabel(cancelLabel)
        }
        .padding(.leading, Metrics.Spacing.l).padding(.trailing, Metrics.Spacing.xs).padding(
            .vertical, Metrics.Spacing.xs
        )
        .accessibilityElement(children: .contain)
    }
}

extension FieldBar.Kind {
    /// A card's draft edit as the bar names it.
    init(_ edit: DraftEdit) {
        self =
            edit.isByHand
            ? .editingDraft(message: edit.bubble + 1, of: edit.bubbles) : .changingDraft(title: edit.title)
    }
}
