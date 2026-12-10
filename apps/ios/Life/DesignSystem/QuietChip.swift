import LifeUI
import SwiftUI

/// An action, or what opens a sheet, as a quiet chip (decision 85): a 14 glyph (when it has one: a label row's chip has
/// none, "Select", "Close 20") then its words, 13 / 600, on a `tint` capsule 32 high in a 44 tap area, no border;
/// `isMuted` for a line that says where something came from, `iconTint` for Life's own mark in `ai`, `isPrimary` for the
/// one primary among a card's chips: filled in `fg`, its words in the page's colour.
struct QuietChip: View {
    enum Look { case text, pill }
    var look = Look.pill
    var isDisabled = false
    let title: String
    let symbol: String?
    /// An app's own mark from the asset catalogue (a maps app's), before the title.
    var mark: String?
    var isMuted = false
    var isBusy = false
    var isPrimary = false
    var iconTint: Color?
    let action: () -> Void

    init(
        _ title: String, symbol: String? = nil, mark: String? = nil, isMuted: Bool = false, isBusy: Bool = false,
        isPrimary: Bool = false, iconTint: Color? = nil, action: @escaping () -> Void
    ) {
        self.isPrimary = isPrimary
        self.title = title
        self.symbol = symbol
        self.mark = mark
        self.isMuted = isMuted
        self.isBusy = isBusy
        self.iconTint = iconTint
        self.action = action
    }

    init(title: String, look: Look = .text, isDisabled: Bool = false, action: @escaping () -> Void) {
        self.init(title, action: action)
        self.look = look
        self.isDisabled = isDisabled
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: Metrics.Spacing.s) {
                if isBusy {
                    Spinner(size: .small)
                } else if let symbol {
                    Image(systemName: symbol).font(.lineStrong).foregroundStyle(iconTint ?? color).accessibilityHidden(
                        true)
                } else if let mark {
                    Image(mark).resizable().scaledToFit().frame(width: Metrics.Chat.badge, height: Metrics.Chat.badge)
                        .clipShape(.rect(cornerRadius: Metrics.Chat.badge / 4)).accessibilityHidden(true)
                }
                Text(title).font(.heading)
            }
            .foregroundStyle(color)
            .padding(.horizontal, Metrics.Spacing.m).frame(minHeight: Metrics.chip)
            .pillFill(look == .text ? Color.clear : isPrimary ? Palette.fg : Palette.tint)
            .frame(minHeight: Metrics.tapTarget).contentShape(.rect)
        }
        .disabled(isDisabled)
        .buttonStyle(.plain).disabled(isBusy)
    }

    /// The chip's colour, its glyph's unless `iconTint` gives it another.
    private var color: Color { isPrimary ? Palette.bg : isMuted ? Palette.muted : Palette.fg }
}
