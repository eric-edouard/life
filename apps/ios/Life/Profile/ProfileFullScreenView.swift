import LifeUI
import SwiftUI

/// Full-screen Person profile wrapped in `PageShell`. Deterministic head, channels and controls draw at once; only
/// late sections show an inline loading state inside `ProfileView`.
struct ProfileFullScreenView: View {
    let presentation: ProfilePresentation

    var body: some View {
        PageShell {
            ProfileView(
                ref: presentation.ref, name: presentation.name, origin: presentation.origin,
                client: presentation.client,
                chat: presentation.chat
            )
        }
    }
}
