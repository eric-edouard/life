import SwiftUI

/// A labelled field (the design's `.field`): its name above, muted, and a 46 pt field on the tile colour.
struct Field: View {
    let label: String
    @Binding var text: String
    var secure = false

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.s4) {
            Text(label).font(Brand.sans(Brand.TextSize.heading, Brand.Weight.s600)).foregroundStyle(Brand.muted)
            Group {
                if secure {
                    SecureField("", text: $text)
                } else {
                    TextField("", text: $text)
                }
            }
            .textFieldStyle(.plain)
            .font(Brand.sans(Brand.TextSize.title))
            .padding(.horizontal, Brand.Spacing.s14)
            .frame(height: Brand.Size.s46)
            .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.control))
        }
    }
}
