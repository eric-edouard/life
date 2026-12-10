import SwiftUI

/// Compact text at ordinary sizes, with its existing reading allowance at accessibility sizes.
internal struct AccessibleLineLimit: ViewModifier {
    @Environment(\.dynamicTypeSize) private var size: DynamicTypeSize
    internal let normal: Int
    internal let accessibility: Int?

    internal func body(content: Content) -> some View {
        content.lineLimit(size.isAccessibilitySize ? accessibility : normal)
    }
}

extension View {
    /// Keeps ordinary text compact and preserves its accessibility reading allowance.
    public func accessibleLineLimit(_ normal: Int = 1, accessibility: Int? = nil) -> some View {
        modifier(AccessibleLineLimit(normal: normal, accessibility: accessibility))
    }
}
