import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Every step that finishes at the computer, its permissions among them, and what each is now.
struct ComputerSetupPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(HostUpdates.self) private var hostUpdates

    /// "2 steps left", in a row's second line.
    static func summary(of steps: [MacStep]) -> String {
        if steps.isEmpty || steps.contains(where: { $0.status == .unknown }) { return "Unknown" }
        let left = steps.count { $0.status != .done }
        return left == 0 ? "All set" : left == 1 ? "1 step left" : "\(left) steps left"
    }

    var body: some View {
        SettingsPageScaffold(
            title: "Computer setup", question: "These steps finish at the computer", ask: .computer
        ) {
            if let view = settings.value {
                RemindAgain(
                    ids: [SettingsReminders.setup, "access", "step:messaging"] + view.macSteps.map { "step:\($0.id)" },
                    about: "When a step here is not done, or stops")
                ComputerSteps(
                    steps: view.macSteps, isWindows: hostUpdates.status?.platform == .windows
                ) { ComputerStepRow(step: $0) }
                SkipSetupStep(place: .page(.computerSetup))
            } else {
                ReadWait(state: settings[""])
            }
        }
        .task { await life.refreshSettings() }
    }
}

private struct ComputerSteps<StepRow: View>: View {
    let steps: [MacStep]
    let isWindows: Bool
    @ViewBuilder let row: (MacStep) -> StepRow

    var body: some View {
        let permissions = steps.filter { $0.id.hasPrefix("permission:") }
        if steps.isEmpty {
            Text("Unknown right now.").font(.titleLight).foregroundStyle(Palette.muted)
        }
        ForEach(steps.filter { !$0.id.hasPrefix("permission:") }) { row($0) }
        if !permissions.isEmpty {
            SettingsGroupTitle(title: isWindows ? "Permissions" : "macOS permissions")
            ForEach(permissions) { row($0) }
        }
    }
}

/// One step: what it is now, and the key that opens it on the computer.
struct ComputerStepRow: View {
    let step: MacStep
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var isOpening = false
    @State private var failure: String?

    var body: some View {
        ComputerStepLine(
            step: step, word: settings.value?.macStepWords?.word(step.status), isOpening: isOpening,
            isOutOfReach: life.isOutOfReach, failure: failure, open: open)
    }

    private func open() {
        if step.signsInHere, let door {
            door.open(.setupStep(step.signInOpening))
            return
        }
        (isOpening, failure) = (true, nil)
        Task {
            failure = await life.openMacSetupStep(step.id)
            isOpening = false
        }
    }
}

private struct ComputerStepLine: View {
    let step: MacStep
    let word: String?
    var isOpening = false
    var isOutOfReach = false
    var failure: String?
    let open: () -> Void

    var body: some View {
        let needsHim = step.status.needsHim
        let isRemoval = step.removesUnlock && needsHim
        let now = step.status == .waiting ? "Waiting for your computer" : word ?? "Unknown"
        SettingsFactRow(
            title: step.label,
            // What it is for shows only while it asks for something.
            detail: [isRemoval ? nil : now, needsHim ? step.caption : nil].compactMap(\.self).joined(separator: "\n"),
            isFlagged: step.status == .broken
        ) {
            if needsHim || step.canOpen {
                GlassKey(
                    title: isOpening ? "Opening" : isRemoval ? "Remove" : needsHim ? "Set up" : "Open",
                    isDisabled: isOpening || isOutOfReach,
                    action: open
                )
                .accessibilityLabel(isRemoval ? step.label : needsHim ? "Set up \(step.label)" : "Open \(step.label)")
                .accessibilityHint(step.signsInHere ? "Signs in on this iPhone" : "Opens on your computer")
                .accessibilityIdentifier(AID.macStep(step.id))
            }
        }
        SettingsFailure(text: failure)
    }
}

#if DEBUG
    #Preview("Computer setup") {
        let steps: [MacStep] = CatalogView.fixture(
            #"[{"id":"ai","label":"Memory sign-in","section":"ai","status":"done","canOpen":false},{"id":"google","label":"Google sign-in","caption":"Connects your mail, calendar and files","section":"sources","status":"needed","canOpen":true},{"id":"network:telegram","label":"Telegram setup","caption":"Lets Life read chats and send approved drafts","section":"messaging","status":"broken","canOpen":true},{"id":"reach","label":"Web address","section":"devicesAndPairing","status":"waiting","canOpen":true},{"id":"power","label":"Never sleep setup","section":"host","canOpen":false},{"id":"permission:photos","label":"Photos","section":"sources","status":"done","canOpen":true}]"#
        )
        let words = ["done": "Done", "needed": "Not set up", "broken": "Stopped working"]
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                ComputerSteps(steps: steps, isWindows: false) { step in
                    ComputerStepLine(step: step, word: words[step.status.rawValue]) { /* made up */  }
                }
                ComputerSteps(steps: Array(steps.suffix(1)), isWindows: true) { step in
                    ComputerStepLine(
                        step: step, word: words[step.status.rawValue], failure: "Your computer didn’t answer."
                    ) { /* made up */  }
                }
                ComputerSteps(steps: [], isWindows: false) { step in
                    ComputerStepLine(step: step, word: nil) { /* made up */  }
                }
            }
            .padding(.horizontal, Metrics.gutter)
        }
        .background(Palette.bg)
    }
#endif
