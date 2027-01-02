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
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            reason
            action
        }
        .task(id: isRead) { if isRead { await settingsActions.refreshSettings() } }
        .onChange(of: step, initial: true) { _, now in
            if now == .signInHere { wasMissing = true }
        }
    }

    /// What he can do now. Another refusal's words stand above, drawn by the thread.
    @ViewBuilder private var reason: some View {
        if entry.failureAction == .signInOnComputer {
            ZStack(alignment: .topLeading) {
                // Life's own words keep their room, so a late read moves nothing.
                AnswerFailureWell(message: entry.failure)
                    .opacity(step.words == nil ? 1 : 0).accessibilityHidden(step.words != nil)
                if let words = step.words {
                    if step == .signInHere {
                        AnswerFailureWell(message: words)
                    } else {
                        Text(words).font(.threadSecondary).foregroundStyle(Palette.fg)
                    }
                }
            }
        }
    }

    private var action: some View {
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
    }

    private func pill(_ title: String, act: @escaping () -> Void) -> some View {
        Button(action: act) { TintPill(title: title) }.buttonStyle(.plain).frame(minHeight: Metrics.tapTarget)
    }

    private func signIn() {
        guard let account, let door else { return }
        door.open(.settings(.setupStep(account.signInOpening)), zoom: .system)
    }

    private func openOnComputer() {
        failure = nil
        Task {
            failure = await settingsActions.openMacSetupStep("agents").map { "It didn’t open on your computer. \($0)" }
        }
    }
}

/// Why Life refused an ask it could not tell was his. Record your voice while his computer says it knows none, then his
/// words to read and ask again. Any other state, or a failed read, offers nothing.
struct VoiceForFailedAsk: View {
    let entry: ThreadEntry
    @Environment(SyncStore.self) private var sync
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.fillAsk) private var fillAsk
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var status: OwnerVoiceStatus?
    @State private var wasMissing = false

    private var isInFront: Bool { scenePhase == .active && isTopLayer }
    private var canRecord: Bool {
        OwnerVoiceRecovery.canRecordMissingVoice(isVoiceUnverified: entry.isVoiceUnverified, status: status)
    }

    var body: some View {
        ZStack(alignment: .topLeading) {
            // The tallest words that can stand here and a step under them keep their room, so a late read moves nothing
            // below. The step itself stands right under the words he sees.
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ZStack(alignment: .topLeading) {
                    line(entry.failure)
                    line(OwnerVoiceRecovery.recordMessage)
                    line(OwnerVoiceRecovery.knownMessage)
                }
                pill("Record your voice") {}
            }
            .hidden()
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                line(
                    OwnerVoiceRecovery.missingVoiceMessage(
                        isVoiceUnverified: entry.isVoiceUnverified, status: status, wasMissing: wasMissing)
                        ?? entry.failure)
                step
            }
        }
        .task(id: isInFront) { if isInFront { status = await sync.readVoice() } }
        .onChange(of: canRecord, initial: true) { _, now in
            if now { wasMissing = true }
        }
    }

    @ViewBuilder private var step: some View {
        if canRecord {
            pill("Record your voice") {
                door?.open(.pendant(.detail(.recordVoice(known: status, saved: { status = $0 }))), zoom: .system)
            }
        } else if status?.state == .ready, wasMissing || entry.spoken?.turn == nil, !entry.words.isEmpty, let fillAsk {
            // With a turn to confirm, "That was me" may still come in this place (`OwnerVoiceConfirmControl`).
            // What the pendant heard is his to read before it is asked again.
            pill("Edit and ask again") { fillAsk(entry.words) }
        }
    }

    private func line(_ words: String) -> some View {
        Text(words).font(.threadSecondary).foregroundStyle(Palette.fg)
    }

    private func pill(_ title: String, act: @escaping () -> Void) -> some View {
        Button(action: act) { TintPill(title: title) }.buttonStyle(.plain).frame(minHeight: Metrics.tapTarget)
    }
}
