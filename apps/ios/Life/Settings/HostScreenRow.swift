import LifeUI
import SwiftUI

/// First on the computer's page: its screen, on this iPhone.
struct HostScreenRow: View {
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    var body: some View {
        RowGroup {
            Row(title: "See my computer", detail: "Its screen, to tap and type from here") {
                RowButton(title: "Open") { door?.open(.computerScreen) }
                    .accessibilityIdentifier(AID.computerScreenRow)
            }
        }
        .disabled(life.isOutOfReach)
    }
}
