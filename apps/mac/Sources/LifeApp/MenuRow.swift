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
            .padding(.vertical, Brand.Spacing.s6)
            .padding(.horizontal, Brand.Spacing.s10)
            .background(over ? Brand.tint : Color.clear, in: RoundedRectangle(cornerRadius: Brand.Radius.s7))
            .contentShape(Rectangle())
            .onHover { over = $0 }
    }
}
