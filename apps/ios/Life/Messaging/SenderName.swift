import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct SenderName: View {
    @Environment(\.dynamicTypeSize) private var typeSize: DynamicTypeSize

    let name: String
    let tone: Int

    var body: some View {
        Text(name).font(.heading).foregroundStyle(ChatLook.senders[tone % ChatLook.senders.count])
            .lineLimit(typeSize.isAccessibilitySize ? nil : 1).padding(.horizontal, Metrics.Spacing.s)
    }
}
