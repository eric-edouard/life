import LifeThreadState
import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// One result, laid out as a chat's row (`ChatListRow`): its face or mark, its name and when, then up to two muted lines
/// with the words he searched in full ink. It opens out of itself.
struct SearchRow<Leading: View>: View {
    let title: String
    var time: String?
    var detail: String?
    let tokens: [String]
    let zoom: String
    /// How wide its mark stands: a chat's face in Messaging.
    var mark = Metrics.Chat.rowFace
    var isSelected = false
    let open: () -> Void
    @ViewBuilder let leading: Leading

    var body: some View {
        Button(action: open) {
            HStack(spacing: Metrics.Spacing.m) {
                leading.frame(width: mark, height: mark)
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                        Text(title).font(.titleLight).foregroundStyle(Palette.fg).accessibleLineLimit()
                        Spacer(minLength: Metrics.Spacing.zero)
                        if let time {
                            Text(time).font(.line).monospacedDigit().fixedSize()
                                .foregroundStyle(Palette.muted)
                        }
                    }
                    if let detail, !detail.isEmpty {
                        Text(emphasized(detail)).font(.body15).foregroundStyle(Palette.muted).lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }
                }
            }
            .padding(.vertical, Metrics.Spacing.s + Metrics.Spacing.optical)
            .contentShape(.rect)
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .pointerRow(selected: isSelected)
        .pageZoomSource(zoom)
        .accessibilityIdentifier(AID.searchResult)
    }

    private func emphasized(_ text: String) -> AttributedString {
        var words = AttributedString(text)
        for range in GlobalSearch.matchRanges(in: text, tokens: tokens) {
            guard let found = Range(range, in: words) else { continue }
            words[found].foregroundColor = Palette.fg
            words[found].inlinePresentationIntent = .stronglyEmphasized
        }
        return words
    }
}

/// The mark of a result that is no one's: Life's answer, what was said aloud, a setting.
struct SearchMark: View {
    let mark: Glyph.Mark
    var size = Metrics.Chat.rowFace

    var body: some View {
        Glyph(mark, size: size * 0.42).foregroundStyle(Palette.fg)
            .frame(width: size, height: size)
            .background(Palette.tint, in: .circle)
            .accessibilityHidden(true)
    }
}
