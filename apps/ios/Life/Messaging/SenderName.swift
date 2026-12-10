import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct SenderName: View {

    let name: String
    let tone: Int

    var body: some View {
        Text(name).font(.heading).foregroundStyle(ChatLook.senders[tone % ChatLook.senders.count])
            .accessibleLineLimit().padding(.horizontal, Metrics.Spacing.s)
    }
}
