import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

struct MatterLinkRow: View {
    let matter: MatterRow
    var origin: String?
    var client: String?
    @Environment(LifeReachability.self) private var reachability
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
                        origin: origin ?? reachability.pairedOrigin?.absoluteString,
                        client: client ?? reachability.pairedClientID,
                        pairing: cards.pairing)),
                zoom: .from(zoomID(zoomScope, matter.id)))
        }
        .pageZoomSource(zoomID(zoomScope, matter.id))
    }
}
