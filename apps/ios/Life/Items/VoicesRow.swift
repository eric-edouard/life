import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// Text-first link row for unnamed voices in the chat thread (`ChatLinkRow`).
/// Tapping opens the voices page on its list (`VoicesFullScreenContent` inside `CardFullScreenView`).
struct VoicesRow: View {
    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()

    private var asks: [RequestThreadItem] { cards.voiceAsks }

    var body: some View {
        if !asks.isEmpty {
            let title = asks.count == 1 ? "Name one voice" : "Name \(asks.count) voices"
            ChatLinkRow(
                title: title,
                marker: .bullet,
                face: .mark(.wave),
                accessibilityID: AID.voicesRow
            ) {
                door?.open(.ask(.voices()), zoomFrom: zoomID(zoomScope))
            }
            .pageZoomSource(zoomID(zoomScope))
        }
    }
}
