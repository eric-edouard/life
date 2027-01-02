import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Every step that finishes at the computer, its permissions among them: a tick each, then what stopped, what is left and
/// what is done.
struct ComputerSetupPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(CaptureStore.self) private var capture
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(OutsideThreadDoor.self) private var door
    @AppStorage(SettingsRepairs.key) private var repairs = SettingsRepairs()

    var body: some View {
        let setup = settings.value.map { ComputerSetup($0, integrations: integrations.value) }
        SettingsPageScaffold(title: "Computer setup", question: setup?.lead, ask: .computer) {
            if let setup {
                LastKnownLine()
                RemindAgain(
                    ids: [SettingsReminders.setup, "access", "step:messaging"] + setup.steps.map { "step:\($0.id)" },
                    about: "When a step here is not done, or stops")
                ComputerSteps(setup: setup, open: open)
                SkipSetupStep(place: .page(.computerSetup))
            } else {
                ReadWait(state: settings[""])
            }
        }
        .task { await life.refreshSettings() }
    }

    /// The step's own sheet, here: it opens there from it, and is followed until it is done.
    private func open(_ step: ComputerSetup.Step) {
        let alerts = SettingsNeeds.now(
            life: life, capture: capture, onboarding: onboarding, reminders: SettingsReminders()
        ).alerts
        if let alert = alerts.first(where: { $0.fix.landing == .computerStep(step.id) }) {
            door.fix(alert, in: $repairs, zoom: .system)
        } else {
            door.open(.settings(.setupStep(.init(id: step.id, isRepair: step.mark == .stopped))), zoom: .system)
        }
    }
}

private struct ComputerSteps: View {
    let setup: ComputerSetup
    let open: (ComputerSetup.Step) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            if !setup.steps.isEmpty {
                StepsRing(setup: setup).frame(maxWidth: .infinity).padding(.bottom, Metrics.Spacing.l)
            }
            ForEach(setup.left) { step in
                StepLeftRow(step: step, isFirst: step == setup.left.first) { open(step) }
            }
            ForEach(setup.skipped) { step in StepLeftRow(step: step) { open(step) } }
            // Life couldn't check these: each says so, and opens there to be looked at.
            ForEach(setup.unknown) { ComputerStepRow(step: $0.step) }
            if !setup.done.isEmpty { DoneSteps(setup: setup) }
        }
        .motion(Motion.standard, value: setup)
    }
}

/// A tick for each step, in Life's order, around how many are done: ink once done, red only when it stopped.
private struct StepsRing: View {
    let setup: ComputerSetup

    var body: some View {
        let done = setup.done.count
        Canvas { context, box in
            let width: CGFloat = Metrics.Settings.stepTick.width
            let length: CGFloat = Metrics.Settings.stepTick.height
            let top: CGFloat = -box.height / 2
            let tick = Path(
                roundedRect: CGRect(x: -width / 2, y: top, width: width, height: length), cornerRadius: width / 2,
                style: .continuous)
            let turn: Double = 360 / Double(setup.steps.count)
            context.translateBy(x: box.width / 2, y: box.height / 2)
            for step in setup.steps {
                context.fill(tick, with: .color(Self.color(step.mark)))
                context.rotate(by: .degrees(turn))
            }
        }
        .frame(width: Metrics.Settings.stepsRing, height: Metrics.Settings.stepsRing)
        .overlay {
            VStack(spacing: Metrics.Spacing.zero) {
                Text(verbatim: "\(done)").font(.settingsState).foregroundStyle(Palette.fg)
                Text("of \(setup.steps.count)").font(.line).foregroundStyle(Palette.muted)
            }
            // A picture of fixed size, read aloud as one line.
            .dynamicTypeSize(.large)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(done) of \(setup.steps.count) done")
    }

    private static func color(_ mark: ComputerSetup.Mark) -> Color {
        switch mark {
        case .done: Palette.fg
        case .stopped: Palette.flag
        case .left, .waiting, .skipped, .unknown: Palette.frame
        }
    }
}

/// A step still to do there, and the way to it.
private struct StepLeftRow: View {
    let step: ComputerSetup.Step
    /// The one to do next.
    var isFirst = false
    let open: () -> Void
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
        layout {
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(step.step.label).font(.rowTitle)
                    .foregroundStyle(step.mark == .skipped ? Palette.muted : Palette.fg)
                if let words {
                    Text(words).font(.line).foregroundStyle(step.mark == .stopped ? Palette.flag : Palette.muted)
                }
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            Button(action: open) { Text(button).frame(minWidth: Metrics.Settings.stepButton - Metrics.Spacing.m * 2) }
                .buttonStyle(.pill(isFirst ? .filled : .quiet, size: .compact, isCompactWidth: true))
                .accessibilityLabel("\(button): \(step.step.label)")
                .accessibilityIdentifier(AID.macStep(step.id))
        }
        .padding(.vertical, Metrics.Spacing.s)
        .frame(minHeight: Metrics.Settings.stepLeft)
    }

    /// What it is for, unless something about it says more.
    private var words: String? {
        switch step.mark {
        case .stopped: "Stopped working"
        case .skipped: "Skipped"
        case .left, .waiting, .done, .unknown: step.step.caption
        }
    }

    private var button: String {
        switch step.mark {
        case .stopped: "Fix"
        case .waiting: "Waiting"
        case .left, .skipped, .done, .unknown: "Set up"
        }
    }
}

/// "11 done", folded: each opens again on the computer.
private struct DoneSteps: View {
    let setup: ComputerSetup
    @State private var isOpen = false

    var body: some View {
        Button {
            Motion.animate { isOpen.toggle() }
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                SettingsRowWords(
                    title: "\(setup.done.count) done", detail: isOpen ? "Tap to fold" : setup.doneNames,
                    isFlagged: false
                )
                .frame(maxWidth: .infinity, alignment: .leading)
                RowValue().rotationEffect(.degrees(isOpen ? 90 : 0))
            }
            .padding(.vertical, Metrics.Spacing.s)
            .frame(minHeight: Metrics.Settings.row)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .accessibilityElement(children: .combine)
        if isOpen {
            ForEach(setup.done) { DoneStepRow(step: $0.step) }.transition(.opacity)
        }
    }
}

private struct DoneStepRow: View {
    let step: MacStep
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @State private var isOpening = false
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            HStack(spacing: Metrics.Spacing.m) {
                Glyph(.tick, size: Metrics.Settings.stepDoneMark).foregroundStyle(Palette.ok)
                    .accessibilityHidden(true)
                Text(step.label).font(.titleLight).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if step.canOpen {
                    Button(action: open) {
                        Text(isOpening ? "Opening" : "Open").font(.lineStrong).foregroundStyle(Palette.fg)
                            .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget, alignment: .trailing)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .disabled(isOpening || reachability.isOutOfReach)
                    .accessibilityLabel("Open \(step.label)")
                    .accessibilityHint("Opens on your computer")
                    .accessibilityIdentifier(AID.macStep(step.id))
                }
            }
            .frame(minHeight: Metrics.tapTarget)
            SettingsFailure(text: failure)
        }
    }

    private func open() {
        (isOpening, failure) = (true, nil)
        Task {
            failure = await settingsActions.openMacSetupStep(step.id)
            isOpening = false
        }
    }
}

/// One step: what it is now, and the key that opens it on the computer.
struct ComputerStepRow: View {
    let step: MacStep
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var isOpening = false
    @State private var failure: String?

    var body: some View {
        ComputerStepLine(
            step: step, word: settings.value?.macStepWords?.word(step.status), isOpening: isOpening,
            isOutOfReach: reachability.isOutOfReach, failure: failure, open: open)
    }

    private func open() {
        if step.signsInHere, let door {
            door.open(.settings(.setupStep(step.signInOpening)), zoom: .system)
            return
        }
        (isOpening, failure) = (true, nil)
        Task {
            failure = await settingsActions.openMacSetupStep(step.id)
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
        let now = step.status == .waiting ? "Waiting for your computer" : word ?? "Unknown"
        SettingsFactRow(
            title: step.label,
            // What it is for shows only while it asks for something.
            detail: [now, needsHim ? step.caption : nil].compactMap(\.self).joined(separator: "\n"),
            isFlagged: step.status == .broken
        ) {
            if needsHim || step.canOpen {
                GlassKey(
                    title: isOpening ? "Opening" : needsHim ? "Set up" : "Open",
                    isDisabled: isOpening || isOutOfReach,
                    action: open
                )
                .accessibilityLabel(needsHim ? "Set up \(step.label)" : "Open \(step.label)")
                .accessibilityHint(
                    step.signsInHere ? "Signs in on this \(DestinationCopy.device)" : "Opens on your computer"
                )
                .accessibilityIdentifier(AID.macStep(step.id))
            }
        }
        SettingsFailure(text: failure)
    }
}

#if DEBUG
    private struct ComputerSetupPreview: View {
        /// Id, name, what it is for, its status and whether he skipped it.
        typealias Step = (id: String, label: String, caption: String, status: String, isSkipped: Bool)

        static let done: [Step] = [
            ("ai", "Memory sign-in", "", "done", false), ("agents", "Agent accounts", "", "done", false),
            ("google", "Google sign-in", "", "done", false),
            ("permission:photos", "Photos", "", "done", false), ("permission:contacts", "Contacts", "", "done", false),
        ]
        static let left: [Step] = [
            ("power", "Never sleep setup", "Life keeps working with the lid closed", "needed", false),
            ("reach", "Web address", "Lets you reach Life from anywhere", "waiting", false),
            ("network:telegram", "Telegram setup", "Lets Life read chats and send approved drafts", "broken", false),
            ("transcription", "Cloud transcription", "", "needed", true),
        ]

        let steps: [Step]

        var body: some View {
            let mac = steps.map {
                #"{"id":"\#($0.id)","label":"\#($0.label)","caption":"\#($0.caption)","section":"host","status":"\#($0.status)","canOpen":true}"#
            }
            let skipped = steps.filter { $0.isSkipped }.map {
                #"{"id":"\#($0.id)","label":"\#($0.label)","gain":"","state":"skipped","isSkippable":true,"macStep":"\#($0.id)"}"#
            }
            let text = """
                {"sections":[],"settings":[],"macSteps":[\(mac.joined(separator: ","))],
                 "setupSteps":[\(skipped.joined(separator: ","))]}
                """
            let setup = ComputerSetup(madeUp { try SettingsView.parsed(text) })
            SettingsPageScaffold(title: "Computer setup", question: setup.lead, ask: .computer) {
                ComputerSteps(setup: setup) { _ in /* made up */ }
            }
            .areaPreview()
        }
    }

    #Preview("Computer setup") { ComputerSetupPreview(steps: ComputerSetupPreview.done + ComputerSetupPreview.left) }
    #Preview("Computer setup, dark") {
        ComputerSetupPreview(steps: ComputerSetupPreview.done + ComputerSetupPreview.left).preferredColorScheme(.dark)
    }
    #Preview("Computer setup, all done") { ComputerSetupPreview(steps: ComputerSetupPreview.done) }
    #Preview("Computer setup, one unknown") {
        ComputerSetupPreview(
            steps: ComputerSetupPreview.done + [("power", "Never sleep setup", "", "newer", false)])
    }
    #Preview("Computer setup, nothing said") { ComputerSetupPreview(steps: []) }
    #Preview("Computer setup, large text") {
        ComputerSetupPreview(steps: ComputerSetupPreview.done + ComputerSetupPreview.left)
            .dynamicTypeSize(.accessibility3)
    }
#endif
