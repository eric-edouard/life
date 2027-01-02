import LifeMessaging
import LifeNavigation
import LifeSettingsMeta
import LifeThreadState
import LifeUI
import SwiftUI

/// The way out of what holds or refused a Send (`SendRecovery`), beside the line that says why. It only opens a
/// page: what waits stays as it is, and goes on his next tap on Send.
struct SendRecoveryButton: View {
    let recovery: SendRecovery
    /// Over Forward…, as a sheet of its own: a page would open under it.
    var isOverSheet = false
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeReachability.self) private var reachability
    @State private var zoomScope = UUID()

    var body: some View {
        let source = zoomID(zoomScope, "send-recovery")
        Button(title) {
            switch recovery {
            case .pair where isOverSheet, .showPIN where isOverSheet:
                door.open(.messaging(.sendRecovery(recovery)), zoom: .from(source))
            case .pair: door.openSettings(.phone(.pair), zoom: .from(source))
            case .reconnect(let place): door.open(.settings(.root(place)), zoom: .from(source))
            case .showPIN(let ref): door.openAsk(.ref(ref), zoom: .from(source))
            case .signInToGoogle(let address):
                door.open(
                    .settings(.setupStep(.init(id: "google", googleAddress: address, isForDraft: true))),
                    zoom: .from(source))
            case .allowAutomation(let target):
                door.open(
                    .settings(
                        .setupStep(.init(id: ComputerStepStage.automation, automationTarget: target, isForDraft: true))),
                    zoom: .from(source))
            }
        }
        .buttonStyle(.pill(isBesideTryAgain ? .quiet : .filled, size: .compact))
        .fixedSize()
        .disabled(isBesideTryAgain && reachability.isOutOfReach)
        .pageZoomSource(source)
        .accessibilityIdentifier(AID.sendRecovery)
    }

    /// Quiet beside Try again, which stays the one primary, and off while no computer can take it.
    private var isBesideTryAgain: Bool {
        switch recovery {
        case .signInToGoogle, .allowAutomation: true
        case .pair, .reconnect, .showPIN: false
        }
    }

    private var title: String {
        switch recovery {
        case .pair: GlanceCopy.pairAgain
        case .reconnect: PhoneCopy.reconnect
        case .showPIN: PhoneCopy.showSignInPIN
        case .signInToGoogle: "Sign in"
        case .allowAutomation: "Allow"
        }
    }
}

/// Pair again, or the card that holds a sign-in's PIN, over the sheet whose Send waits on it. Closing it comes back to
/// what he picked; pairing again closes both (`RootView`), for the chat he picked was the last pairing's.
struct SendRecoverySheet: View {
    let recovery: SendRecovery
    let close: () -> Void

    var body: some View {
        page.toolbar { CloseItem(close: close) }.background(Palette.bg).sheetStack().presentationBackground(Palette.bg)
    }

    @ViewBuilder private var page: some View {
        switch recovery {
        case .pair: SettingsPageView(page: .phone(.pair))
        case .showPIN(let ref): PINCard(ref: ref)
        case .reconnect, .signInToGoogle, .allowAutomation: EmptyView()  // Each opens in a sheet of its own already.
        }
    }

    private struct PINCard: View {
        /// Kept: another would read the card again.
        @State private var presentation: AskPresentation
        @Environment(ThreadRequests.self) private var cards

        init(ref: String) { _presentation = State(initialValue: .ref(ref)) }

        var body: some View {
            CardFullScreenView(presentation: presentation)
                .onDisappear { cards.closeOpenedAsk(id: presentation.id) }
        }
    }
}
