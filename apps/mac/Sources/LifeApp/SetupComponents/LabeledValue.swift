import SwiftUI

/// One line of a block (the design's `.kv`): what it is, muted, and its value, 600, at the right.
struct LabeledValue<Label: View>: View {
    let value: String
    @ViewBuilder let label: Label

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Brand.Spacing.s12) {
            label.font(Brand.sans(Brand.FontSize.s14_5)).foregroundStyle(Brand.muted)
            Spacer(minLength: Brand.Size.s12)
            Text(value).font(Brand.sans(Brand.FontSize.s14_5, Brand.Weight.s600)).multilineTextAlignment(.trailing)
        }
    }
}
