import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// Text-first link row for unnamed voices in the chat thread (`ChatLinkRow`).
/// Tapping opens the voices page on its list (`VoicesFullScreenContent` inside `CardFullScreenView`).
struct VoicesRow: View {
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()

    private var asks: [RequestThreadItem] { cards.voiceAsks }

    var body: some View {
        if !asks.isEmpty {
            ChatLinkRow(
                title: PhoneCopy.nameVoices(asks.count),
                marker: .bullet,
                face: .mark(.wave),
                accessibilityID: AID.voicesRow
            ) {
                door?.open(.ask(.voices()), zoom: .from(zoomID(zoomScope)))
            }
            .pageZoomSource(zoomID(zoomScope))
        }
    }
}
