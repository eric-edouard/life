import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// Full-screen Person profile wrapped in `PageShell`.
struct ProfileFullScreenView: View {
    let presentation: ProfilePresentation
    @Environment(LifeStore.self) private var life

    var body: some View {
        PageShell(
            isLoading: (life.person[presentation.ref] ?? ReadState()).isAwaitingFirstValue && !life.isOutOfReach
        ) {
            ProfileView(
                ref: presentation.ref, name: presentation.name, origin: presentation.origin, client: presentation.client
            )
        }
    }
}
