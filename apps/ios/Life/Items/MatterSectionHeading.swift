import LifeWire
import LifeUI
import SwiftUI

struct MatterSectionHeading: View {
    let title: String

    init(_ title: String) {
        self.title = title
    }

    var body: some View {
        Text(title)
            .font(.heading)
            .foregroundStyle(Palette.muted)
    }
}
