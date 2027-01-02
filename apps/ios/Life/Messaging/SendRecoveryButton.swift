import LifeMessaging
import LifeUI
import SwiftUI

/// The way out of what holds a Send (`MessagingStore.sendRecovery`), beside the line that says why. It only opens a
/// page: what waits stays as it is, and goes on his next tap on Send.
struct SendRecoveryButton: View {
    let recovery: SendRecovery
    @Environment(OutsideThreadDoor.self) private var door
    @State private var zoomScope = UUID()

    var body: some View {
        let source = zoomID(zoomScope, "send-recovery")
        Button(title) {
            switch recovery {
            case .pair: door.openSettings(.phone(.pair), zoom: .from(source))
            case .reconnect(let place): door.open(.settings(place), zoom: .from(source))
            case .showPIN(let ref): door.openAsk(.ref(ref), zoom: .from(source))
            }
        }
        .buttonStyle(.pill(.filled, size: .compact))
        .fixedSize()
        .pageZoomSource(source)
        .accessibilityIdentifier(AID.sendRecovery)
    }

    private var title: String {
        switch recovery {
        case .pair: GlanceCopy.pairAgain
        case .reconnect: PhoneCopy.reconnect
        case .showPIN: PhoneCopy.showSignInPIN
        }
    }
}
