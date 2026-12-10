import SwiftUI

/// One line of a block (the design's `.kv`): what it is, muted, and its value, 600, at the right.
struct LabeledValue<Label: View>: View {
    let value: String
    @ViewBuilder let label: Label

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Brand.Spacing.m) {
            label.font(Brand.sans(Brand.FontSize.inviteLink)).foregroundStyle(Brand.muted)
            Spacer(minLength: Brand.Size.actionSymbol)
            Text(value).font(Brand.sans(Brand.FontSize.inviteLink, Brand.Weight.semibold)).multilineTextAlignment(
                .trailing)
        }
    }
}
