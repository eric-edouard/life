import LifeMessaging
import LifeUI
import SwiftUI

/// The way out of what holds or refused a Send (`SendRecovery`), beside the line that says why. It only opens a
/// page: what waits stays as it is, and goes on his next tap on Send.
struct SendRecoveryButton: View {
    let recovery: SendRecovery
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeReachability.self) private var reachability
    @State private var zoomScope = UUID()

    var body: some View {
        let source = zoomID(zoomScope, "send-recovery")
        Button(title) {
            switch recovery {
            case .pair: door.openSettings(.phone(.pair), zoom: .from(source))
            case .reconnect(let place): door.open(.settings(place), zoom: .from(source))
            case .showPIN(let ref): door.openAsk(.ref(ref), zoom: .from(source))
            // Asked again even where the last read says it is signed in: Google just refused it.
            case .signInToGoogle(let address):
                door.open(
                    .setupStep(.init(id: "google", asksAgain: true, googleAddress: address)), zoom: .from(source))
            }
        }
        .buttonStyle(.pill(asksGoogle ? .quiet : .filled, size: .compact))
        .fixedSize()
        .disabled(asksGoogle && reachability.isOutOfReach)
        .pageZoomSource(source)
        .accessibilityIdentifier(AID.sendRecovery)
    }

    /// Quiet beside Try again, which stays the one primary, and off while no computer can take the sign-in.
    private var asksGoogle: Bool { if case .signInToGoogle = recovery { true } else { false } }

    private var title: String {
        switch recovery {
        case .pair: GlanceCopy.pairAgain
        case .reconnect: PhoneCopy.reconnect
        case .showPIN: PhoneCopy.showSignInPIN
        case .signInToGoogle: "Sign in"
        }
    }
}
