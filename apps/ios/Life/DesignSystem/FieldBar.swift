import LifeWire
import LifeUI
import SwiftUI

/// The one bar over the field (§10.5): what his next Send answers or changes, with × to drop it. Replying to a
/// message (who, then its words), editing his sent message (its original, muted; the field holds the new words), editing
/// one message of a card's draft, or saying what Life should change in it (each one line of one height: the draft itself
/// is in front of him, and going from one to the other moves nothing). One bar for all of them, never a bar per kind.
struct FieldBar: View {
    enum Kind: Equatable {
        case replying(to: String, quote: String)
        /// He answers one of Life's questions in his own words.
        case answering(question: String)
        case editingMessage(original: String)
        /// He rewrites message `message` (from 1) of a draft's `of` himself.
        case editingDraft(message: Int, of: Int)
        /// He says what to change; Life redrafts.
        case changingDraft
        /// He says what a new draft should be about; Life writes it.
        case writingDraft
        /// He answers a card option that needs words (or "Something else"), naming the answer and the request.
        case answeringCard(label: String, title: String)
    }

    private static let quotePreviewLines: Int = 2

    let kind: Kind
    /// Another answer runs on the same card: Send waits.
    var isBusy = false
    /// The draft's quick edits ("Shorter"), on the bar's line; `areEditsOff` once he writes his own change.
    var quickEdits: [String] = []
    var areEditsOff = false
    var pickQuickEdit: (String) -> Void = { _ in /* none shown */ }
    let cancel: () -> Void

    private var heading: String {
        if isWaiting { return "Another answer is running…" }
        return switch kind {
        case .replying(let name, _): "Replying to \(name)"
        case .answering: "Your answer"
        case .editingMessage: "Editing message"
        case .editingDraft(_, of: 1): "Editing the draft"
        case .editingDraft(let message, let count): "Editing message \(message) of \(count)"
        case .changingDraft: "Life changes the draft"
        case .writingDraft: "Life writes the draft"
        case .answeringCard(let label, _): label
        }
    }

    /// A message he rewrites is in front of him, whatever its last save is doing.
    private var isWaiting: Bool { if case .editingDraft = kind { false } else { isBusy } }

    private var cancelLabel: String {
        switch kind {
        case .replying: "Cancel reply"
        case .answering, .answeringCard: "Back to the answers"
        case .editingMessage, .editingDraft: "Cancel edit"
        case .changingDraft: "Cancel change"
        case .writingDraft: "Back to the suggestions"
        }
    }

    /// A message's words, on their own quiet card inside the field's glass, which stays as it is around them.
    private var hasQuote: Bool {
        switch kind {
        case .replying, .answering, .answeringCard, .editingMessage: true
        case .editingDraft, .changingDraft, .writingDraft: false
        }
    }

    /// At accessibility sizes the chips need a row of their own.
    @Environment(\.dynamicTypeSize) private var size
    private var edits: some View {
        EditChips(edits: quickEdits, isOneLine: !size.isAccessibilitySize, pick: pickQuickEdit)
            .disabled(isBusy || areEditsOff)
    }

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            line
            if !quickEdits.isEmpty, size.isAccessibilitySize {
                edits.padding(.horizontal, Metrics.Spacing.m).padding(.bottom, Metrics.Spacing.s)
            }
        }
        .accessibilityElement(children: .contain)
    }

    private var line: some View {
        HStack(spacing: Metrics.Spacing.s) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                Text(heading).font(.metaStrong).foregroundStyle(isWaiting ? Palette.flag : Palette.muted)
                switch kind {
                case .replying(_, let words), .answering(let words), .answeringCard(_, let words),
                    .editingMessage(let words):
                    Text(words).font(.line).foregroundStyle(Palette.muted).accessibleLineLimit(
                        Self.quotePreviewLines, accessibility: Metrics.messagePreviewLines)
                case .editingDraft, .changingDraft, .writingDraft: EmptyView()
                }
            }
            .layoutPriority(1)
            if !quickEdits.isEmpty, !size.isAccessibilitySize {
                // The ✕ keeps its own room inside its target.
                edits.padding(.trailing, -Metrics.Spacing.compact)
            } else {
                Spacer(minLength: 0)
            }
            Button(action: cancel) {
                Glyph(.close, size: 16).foregroundStyle(Palette.fg).frame(
                    width: Metrics.cancelDisc, height: Metrics.cancelDisc
                )
                .background(Palette.tint, in: .circle)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).contentShape(.rect)
            }
            .buttonStyle(.plain).accessibilityLabel(cancelLabel)
        }
        .padding(.leading, hasQuote ? Metrics.Spacing.m : Metrics.Spacing.l)
        .padding(.trailing, hasQuote ? Metrics.Spacing.zero : Metrics.Spacing.xs)
        .padding(.vertical, Metrics.Spacing.xs)
        .background(
            Palette.fg.opacity(hasQuote ? Metrics.Opacity.well / 2 : 0),
            in: .rect(cornerRadius: Metrics.Radius.pill - Metrics.Spacing.s)
        )
        .padding(.horizontal, hasQuote ? Metrics.Spacing.s : Metrics.Spacing.zero)
        .padding(.top, hasQuote ? Metrics.Spacing.s : Metrics.Spacing.zero)
    }
}

extension FieldBar.Kind {
    /// A card's draft edit as the bar names it.
    init(_ edit: DraftEdit) {
        self =
            switch edit.kind {
            case .byHand: .editingDraft(message: edit.bubble + 1, of: edit.bubbles)
            case .byWords: .changingDraft
            case .toWrite: .writingDraft
            case .answeringCard(_, let label): .answeringCard(label: label, title: edit.title)
            }
    }
}
