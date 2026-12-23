import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// Full-screen Person profile wrapped in `PageShell`.
struct ProfileFullScreenView: View {
    let presentation: ProfilePresentation
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<PersonNow>.self) private var person

    var body: some View {
        PageShell(
            isLoading: person[presentation.ref].isAwaitingFirstValue && !life.isOutOfReach
        ) {
            ProfileView(
                ref: presentation.ref, name: presentation.name, origin: presentation.origin,
                client: presentation.client,
                chat: presentation.chat
            )
        }
    }
}
