import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

struct MatterLinkRow: View {
    let matter: MatterRow
    var origin: String?
    var client: String?
    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()

    var body: some View {
        ChatLinkRow(
            title: matter.name,
            face: matter.icon.flatMap { LifeIcon.has($0.key) ? .icon($0.key) : nil } ?? .mark(.bubble)
        ) {
            door?.open(
                .matter(
                    MatterPresentation(
                        matterId: matter.id, title: matter.name,
                        origin: origin ?? life.pairedOrigin?.absoluteString,
                        client: client ?? life.pairedClientID,
                        pairing: cards.pairing)),
                zoom: .from(zoomID(zoomScope, matter.id)))
        }
        .pageZoomSource(zoomID(zoomScope, matter.id))
    }
}
