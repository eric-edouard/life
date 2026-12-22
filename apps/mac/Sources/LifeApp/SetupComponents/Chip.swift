import SwiftUI

/// A small action (the design's `.chip`): one step taken back, or the fix a failure offers.
struct Chip: View {
    let words: String
    var small = false
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            Text(words)
                .font(Brand.sans(small ? Brand.FontSize.small : Brand.TextSize.line, Brand.Weight.semibold))
                .foregroundStyle(Brand.fg)
                .padding(.horizontal, small ? Brand.Spacing.m : Brand.Spacing.content)
                .frame(height: small ? Brand.Size.compactControlHeight : Brand.Size.controlHeight)
                .background(Brand.tint, in: Brand.pill)
                .padding(.vertical, Brand.Spacing.xs)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
