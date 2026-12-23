import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A group sender's name over the first bubble of their run, in their colour (`ChatRuns.Place.senderTone`).
struct SenderName: View {

    let name: String
    let tone: Int

    var body: some View {
        Text(name).font(.heading).foregroundStyle(ChatLook.senders[tone % ChatLook.senders.count])
            .accessibleLineLimit().padding(.horizontal, Metrics.Spacing.s)
    }
}
