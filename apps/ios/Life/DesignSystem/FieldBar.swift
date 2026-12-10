import LifeWire
import LifeUI
import SwiftUI

/// The one bar over the field (§10.5): what his next Send answers or changes, with × to drop it. Replying to a
/// message (who, then its words), editing his sent message (its original, muted; the field holds the new words), or
/// editing or changing a card's draft. One bar for all of them, never a bar per kind.
struct FieldBar: View {
    enum Kind: Equatable {
        case replying(to: String, quote: String)
        case editingMessage(original: String)
        /// He rewrites a draft himself.
        case editingDraft(title: String)
        /// He says what to change; Life redrafts.
        case changingDraft(title: String)
    }

    let kind: Kind
    /// Another answer runs on the same card: Send waits.
    var isBusy = false
    let cancel: () -> Void

    private var heading: String {
        if isBusy { return "Another answer is running…" }
        return switch kind {
        case .replying(let name, _): "Replying to \(name)"
        case .editingMessage: "Editing message"
        case .editingDraft: "Editing draft"
        case .changingDraft: "Changing draft"
        }
    }

    private var cancelLabel: String {
        switch kind {
        case .replying: "Cancel reply"
        case .editingMessage, .editingDraft: "Cancel edit"
        case .changingDraft: "Cancel change"
        }
    }

    @Environment(\.dynamicTypeSize) private var typeSize: DynamicTypeSize

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                Text(heading).font(.metaStrong).foregroundStyle(isBusy ? Palette.flag : Palette.muted)
                switch kind {
                case .replying(_, let words), .editingMessage(let words):
                    Text(words).font(.line).foregroundStyle(Palette.muted).lineLimit(
                        typeSize.isAccessibilitySize ? Metrics.messagePreviewLines : 1)
                case .editingDraft(let title), .changingDraft(let title):
                    Text(title).font(.bodyStrong).lineLimit(typeSize.isAccessibilitySize ? nil : 1)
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
        self = edit.kind == .byWords ? .changingDraft(title: edit.title) : .editingDraft(title: edit.title)
    }
}
