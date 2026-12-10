import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

struct PeopleRow: View {
    let refs: [String]
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()

    var body: some View {
        let open = refs.filter { life.cards.ask($0)?.isAnswerable == true }
        if !open.isEmpty {
            ChatLinkRow(
                title: open.count == 1 ? "Confirm one person" : "Confirm \(open.count) people",
                marker: .bullet, face: .mark(.person), accessibilityID: AID.peopleRow
            ) {
                door?.open(.ask(.people(open)), zoomFrom: zoomID(zoomScope))
            }
            .pageZoomSource(zoomID(zoomScope))
        }
    }
}
