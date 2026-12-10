import SwiftUI

extension View {
    /// A menu row's hit area and highlight: full width, the design's 6 by 10 padding, cream at a tenth under the pointer.
    func menuRow() -> some View { modifier(MenuRow()) }
}

private struct MenuRow: ViewModifier {
    @State private var over = false

    func body(content: Content) -> some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, Brand.Spacing.compact)
            .padding(.horizontal, Brand.Spacing.row)
            .background(over ? Brand.tint : Color.clear, in: RoundedRectangle(cornerRadius: Brand.Radius.menuRow))
            .contentShape(Rectangle())
            .onHover { over = $0 }
    }
}
