import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

struct ProfileFullScreenView: View {
    let presentation: ProfilePresentation

    var body: some View {
        PageShell {
            ProfileView(
                ref: presentation.ref, name: presentation.name, origin: presentation.origin, client: presentation.client
            )
        }
    }
}
