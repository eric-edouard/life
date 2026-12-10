import SwiftUI

/// A labelled field (the design's `.field`): its name above, muted, and a 46 pt field on the tile colour.
struct Field: View {
    let label: String
    @Binding var text: String
    var secure = false

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
            Text(label).font(Brand.sans(Brand.TextSize.heading, Brand.Weight.semibold)).foregroundStyle(Brand.muted)
            Group {
                if secure {
                    SecureField("", text: $text)
                } else {
                    TextField("", text: $text)
                }
            }
            .textFieldStyle(.plain)
            .font(Brand.sans(Brand.TextSize.title))
            .padding(.horizontal, Brand.Spacing.iconText)
            .frame(height: Brand.Size.fieldHeight)
            .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.control))
        }
    }
}
