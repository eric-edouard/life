import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

/// The way to the AI account a failed ask needs, then the same ask again, on his tap alone.
struct AccountForFailedAsk: View {
    let entry: ThreadEntry
    /// Read again while it is the newest: on its first look, and each time he comes back to the thread.
    let isLatestAsk: Bool
    /// The same ask, sent again.
    let askAgain: () -> Void
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?
    @Environment(\.fillAsk) private var fillAsk
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var wasMissing = false
    /// Why the sign-in step he tapped didn't open on his computer.
    @State private var failure: String?

    private var account: MacStep? { settings?.value?.macStep("agents") }
    private var step: FailedAskAccountStep {
        .init(entry, status: account?.status, wasMissing: wasMissing, isLatest: isLatestAsk)
    }
    private var computerTitle: String {
        entry.failureAction == .signInOnComputer ? "Sign in on your computer" : "AI accounts on your computer"
    }
    private var isRead: Bool { isLatestAsk && scenePhase == .active && isTopLayer }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ZStack(alignment: .topLeading) {
                // The longest label holds the row's room, so a late read moves nothing at any text size.
                pill(computerTitle) {}.hidden()
                switch step {
                case .signInHere: pill("Sign in") { signIn() }.disabled(reachability.isOutOfReach)
                case .atComputer:
                    pill(computerTitle) { openOnComputer() }.disabled(reachability.isOutOfReach)
                case .askAgain: pill("Try again", act: askAgain)
                case .edit: pill("Edit and ask again") { fillAsk?(entry.words) }
                }
            }
            // Past once another step is offered: its words go and keep their room.
            SettingsFailure(text: failure)
                .opacity(step == .atComputer ? 1 : 0).accessibilityHidden(step != .atComputer)
        }
        .task(id: isRead) { if isRead { await settingsActions.refreshSettings() } }
        .onChange(of: step, initial: true) { _, now in
            if now == .signInHere { wasMissing = true }
        }
    }

    private func pill(_ title: String, act: @escaping () -> Void) -> some View {
        Button(action: act) { TintPill(title: title) }.buttonStyle(.plain).frame(minHeight: Metrics.tapTarget)
    }

    private func signIn() {
        guard let account, let door else { return }
        door.open(.setupStep(account.signInOpening), zoom: .system)
    }

    private func openOnComputer() {
        failure = nil
        Task {
            failure = await settingsActions.openMacSetupStep("agents").map { "It didn’t open on your computer. \($0)" }
        }
    }
}

/// Under "Life doesn't know your voice yet": Record your voice while his computer says none is set up, then his words to
/// read and ask again. Anything else it says, or a failed read, offers nothing. Its room is held, so a read moves nothing.
struct VoiceForFailedAsk: View {
    let words: String
    let failure: String
    @Environment(SyncStore.self) private var sync
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.fillAsk) private var fillAsk
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var status: OwnerVoiceStatus?

    private var isInFront: Bool { scenePhase == .active && isTopLayer }

    var body: some View {
        HStack {
            if OwnerVoiceRecovery.canRecordMissingVoice(failure: failure, status: status) {
                pill("Record your voice") {
                    door?.open(.pendantSheet(.recordVoice(known: status, saved: { status = $0 })), zoom: .system)
                }
            } else if status?.state == .ready, !words.isEmpty, let fillAsk {
                // What the pendant heard is his to read before it is asked again.
                pill("Edit and ask again") { fillAsk(words) }
            }
        }
        .frame(minHeight: Metrics.tapTarget)
        .task(id: isInFront) { if isInFront { status = await sync.readVoice() } }
    }

    private func pill(_ title: String, act: @escaping () -> Void) -> some View {
        Button(action: act) { TintPill(title: title) }.buttonStyle(.plain)
    }
}
