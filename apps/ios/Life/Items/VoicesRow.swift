import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// Text-first link row for unnamed voices in the chat thread (`ChatLinkRow`).
/// Tapping opens the full-screen voice naming view (`VoicesFullScreenContent` inside `CardFullScreenView`).
struct VoicesRow: View {
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()

    private var asks: [RequestThreadItem] { life.cards.voiceAsks }

    var body: some View {
        if !asks.isEmpty {
            let title = asks.count == 1 ? "Name one voice" : "Name \(asks.count) voices"
            ChatLinkRow(
                title: title,
                marker: .bullet,
                face: .mark(.wave),
                accessibilityID: AID.voicesRow
            ) {
                door?.open(.ask(.voices(selectedRef: asks.first?.ref)), zoomFrom: zoomID(zoomScope))
            }
            .pageZoomSource(zoomID(zoomScope))
        }
    }
}

/// The guessed people as one link row: its tap goes through them one by one, each card as it stands alone.

/// Full-screen voice naming experience inside `CardFullScreenView`: plays one short clip at a time, offers Life's
/// suggestion or person search (keyboard never opens unless the user explicitly taps "Someone else" / "Say who it is").
