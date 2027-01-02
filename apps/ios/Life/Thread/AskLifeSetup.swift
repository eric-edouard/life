import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Under an ask that found Ask Life not set up, paused or with no account: the place that settles it, then the same ask
/// again, on his tap alone.
struct SetupForFailedAsk: View {
    let entry: ThreadEntry
    /// Only the newest offers a step, read again on its first look and each time he comes back to the thread.
    let isLatestAsk: Bool
    /// The same ask, sent again.
    let askAgain: () -> Void
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?
    @Environment(\.fillAsk) private var fillAsk
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var wasMissing = false

    private var readiness: AskLifeReadiness { .init(settings?.value) }
    private var isRead: Bool { scenePhase == .active && isTopLayer }

    var body: some View {
        if isLatestAsk {
            ZStack(alignment: .topLeading) {
                // The tallest step holds the room, so a late read moves nothing.
                if entry.failureAction == .setUpAI {
                    AISetupOnComputer().hidden()
                } else {
                    AskLifePill(title: "Settings › Automation") {}.hidden()
                }
                step
            }
            .task(id: isRead) { if isRead { await settingsActions.refreshSettings() } }
            .onChange(of: readiness, initial: true) { _, now in
                if now == .needsSetup || now == .needsAccount { wasMissing = true }
            }
        }
    }

    @ViewBuilder private var step: some View {
        switch FailedAskSetupStep(entry, readiness: readiness, wasMissing: wasMissing, isLatest: isLatestAsk) {
        case .setUpAI: AISetupOnComputer()
        case .automation: AskLifeSettingsPill(area: .automation)
        case .aiUsage: AskLifeSettingsPill(area: .aiUsage)
        case .askAgain: AskLifePill(title: "Try again", act: askAgain)
        case .edit: AskLifePill(title: "Edit and ask again") { fillAsk?(entry.words) }
        case nil: EmptyView()
        }
    }
}

/// An empty chat Ask Life can't answer in yet: why, as far as the computer said, and the one place that settles it.
struct SetupBeforeFirstAsk: View {
    let settings: SettingsView?

    var body: some View {
        switch AskLifeReadiness(settings) {
        case .needsSetup:
            line("Set up AI to ask Life questions.")
            AISetupOnComputer(alignment: .center)
        case .paused:
            line("Automatic work is off, so Life can’t answer.")
            AskLifeSettingsPill(area: .automation)
        case .needsAccount:
            line("Choose an AI account for Ask Life.")
            AskLifeSettingsPill(area: .aiUsage)
        case .ready:
            line("Ask Life anything")
        case .unknown where MainSessionPillPresentation.needsAISetup(settings):
            line("Set up AI in Settings to ask Life questions.")
            AskLifeSettingsPill(area: .aiUsage)
        case .unknown:
            line("Life couldn’t check your AI account.")
            AskLifeSettingsPill(area: .aiUsage)
        }
    }

    private func line(_ words: String) -> some View {
        Text(words).font(.threadCaption).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
    }
}

/// Opens AI setup on the computer, and says whether it opened, in room it always keeps.
private struct AISetupOnComputer: View {
    var alignment = HorizontalAlignment.leading
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @State private var isOpening = false
    @State private var hasOpened = false
    @State private var failure: String?

    var body: some View {
        VStack(alignment: alignment, spacing: Metrics.Spacing.s) {
            AskLifePill(title: "Set up AI on your computer", act: open)
                .disabled(reachability.isOutOfReach || isOpening)
            ZStack(alignment: Alignment(horizontal: alignment, vertical: .top)) {
                Text("Opened on your computer").font(.line).foregroundStyle(Palette.muted)
                    .opacity(hasOpened ? 1 : 0).accessibilityHidden(!hasOpened)
                SettingsFailure(text: failure)
            }
        }
    }

    private func open() {
        (isOpening, hasOpened, failure) = (true, false, nil)
        Task {
            failure = await settingsActions.openMacSetupStep("ai").map { "It didn’t open on your computer. \($0)" }
            (isOpening, hasOpened) = (false, failure == nil)
        }
    }
}

/// Opens one area of Settings, and changes nothing there.
private struct AskLifeSettingsPill: View {
    let area: SettingsArea
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    var body: some View {
        AskLifePill(title: "Settings › \(area.title)") { door?.openSettings(.area(area), zoom: .system) }
    }
}

private struct AskLifePill: View {
    let title: String
    let act: () -> Void

    var body: some View {
        Button(action: act) { TintPill(title: title) }.buttonStyle(.plain).frame(minHeight: Metrics.tapTarget)
    }
}
