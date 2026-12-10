import SwiftUI

/// Compact text at ordinary sizes, with its existing reading allowance at accessibility sizes.
private struct AccessibleLineLimit: ViewModifier {
    @Environment(\.dynamicTypeSize) private var size: DynamicTypeSize
    let normal: Int
    let accessibility: Int?

    func body(content: Content) -> some View {
        content.lineLimit(size.isAccessibilitySize ? accessibility : normal)
    }
}

extension View {
    /// Keeps ordinary text compact and preserves its accessibility reading allowance.
    public func accessibleLineLimit(_ normal: Int = 1, accessibility: Int? = nil) -> some View {
        modifier(AccessibleLineLimit(normal: normal, accessibility: accessibility))
    }
}
