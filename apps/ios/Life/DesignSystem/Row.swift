import LifeUI
import SwiftUI

/// One row of a `RowGroup`: a title, an optional second line, and one thing at the trailing edge (a `RowValue`, a
/// `RowMenu`, a `RowSwitch`, a `StateMark`, a `RowButton`). The state sets the second line and the spinner.
struct Row<Trailing: View>: View {
    var onDetails: (() -> Void)?
    let title: String
    /// A symbol in line style (`Image(symbol:)`: the system's or an agent's mark), in a 28 slot before the title.
    var icon: String?
    var iconTint = Palette.icon
    var detail: String?
    var state = RowState.known
    /// His mark follows the name on its last line.
    var isMarked = false
    /// A list's row takes its height from its list (`groupedRow`); a settings row keeps 52 at least, one line or two.
    var isInList = false
    @ViewBuilder var trailing: Trailing

    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.isFadedAsBlock) private var isFadedAsBlock

    var body: some View {
        let text = VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
            titleText.font(.rowTitle).foregroundStyle(Palette.fg)
            TapLine(state: state, detail: detail, isInRow: true)
        }
        .fixedSize(horizontal: false, vertical: true)
        .contentShape(.rect)
        .onTapGesture { onDetails?() }
        .accessibilityAddTraits(onDetails == nil ? [] : .isButton)
        .frame(maxWidth: .infinity, alignment: .leading)
        // Disabled only the words fade, its control showing its own state (`RowSwitch`, `RowValue`); in a block that
        // fades as one (`fadedAsBlock`), the block fades them.
        .opacity(isEnabled || isFadedAsBlock ? 1 : Metrics.Opacity.faded)
        let end = HStack(spacing: Metrics.Spacing.s) {
            if state == .asking || state == .saving { StateGlyph.busy }
            if state != .asking { trailing }
        }
        .tint(Palette.fg)
        // The title wraps before its value is squeezed.
        .fixedSize(horizontal: true, vertical: false)
        // At the accessibility sizes the trailing control goes under the text, so no word is squeezed.
        let stacked = size.isAccessibilitySize
        return Group {
            if stacked {
                HStack(alignment: .top, spacing: Metrics.Spacing.m) {
                    iconView
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        text; end
                    }
                }
            } else {
                HStack(spacing: Metrics.Spacing.m) {
                    iconView; text; end
                }
            }
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .padding(.vertical, Metrics.Spacing.s)
        .frame(minHeight: isInList ? nil : Metrics.settingsRow)
        .contentShape(.rect)
    }

    @ViewBuilder private var iconView: some View {
        if let icon {
            Image(systemName: icon).font(.header).foregroundStyle(iconTint)
                .frame(width: Metrics.Chat.headFace).accessibilityHidden(true)
        }
    }

    /// The name, and his mark after it on its last line.
    private var titleText: Text {
        let flag = Text(Image(systemName: "flag.fill")).font(Font.caption2.weight(.semibold)).foregroundStyle(
            Palette.icon)
        return isMarked ? Text("\(title) \(flag)") : Text(verbatim: title)
    }
}

extension Row where Trailing == EmptyView {
    init(
        title: String, icon: String? = nil, iconTint: Color = Palette.icon, detail: String? = nil,
        state: RowState = .known, isInList: Bool = false
    ) {
        self.init(title: title, icon: icon, iconTint: iconTint, detail: detail, state: state, isInList: isInList) {}
    }
}
