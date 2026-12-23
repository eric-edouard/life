import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// When his computer may sleep: his two switches read as one choice, and what holds now.
struct ComputerSleep: Equatable {
    enum Choice: Hashable, CaseIterable {
        case never, whenIdle, system

        var title: String {
            switch self {
            case .never: "Never"
            case .whenIdle: "When no agent works"
            case .system: "System default"
            }
        }

        /// The hours of a made-up day it sleeps.
        var asleep: Set<Int> {
            switch self {
            case .never: []
            case .whenIdle: Set(1...5)
            case .system: Set(0...6).union([13, 14, 23])
            }
        }
    }

    /// Nil when Life couldn't read it.
    var choice: Choice?
    /// Never is on and the computer hasn't let Life do it yet.
    var needsSetup = false
    /// That setup is open on the computer.
    var isWaiting = false
    /// Keep awake while agents work, which holds while Never doesn't.
    var keepsAwake = false
    /// What the computer does now against his choice, in words.
    var exception: String?

    init(
        choice: Choice?, needsSetup: Bool = false, isWaiting: Bool = false, keepsAwake: Bool = false,
        exception: String? = nil
    ) {
        (self.choice, self.needsSetup, self.isWaiting) = (choice, needsSetup, isWaiting)
        (self.keepsAwake, self.exception) = (keepsAwake, exception)
    }

    init(_ view: SettingsView?) {
        guard let view, let never = view.setting("host.neverSleep"), !never.isUnavailable else { return }
        let keep = view.setting("agentService.keepAwake")
        keepsAwake = keep?.value.isOn == true
        choice = never.value.isOn ? .never : keepsAwake ? .whenIdle : .system
        let power = view.hostPower
        needsSetup = never.value.isOn && power?.state == "needsGrant"
        isWaiting = needsSetup && view.macStep("power")?.status == .waiting
        exception =
            switch power?.state {
            case "battery": "The battery is low, so it can sleep for now."
            case "heat": "It’s too hot, so it can sleep for now."
            case "on", nil: nil
            default: power?.isHeld == true ? "Another app keeps it awake now." : nil
            }
    }

    /// What really holds: Never does nothing until its setup is done.
    var inEffect: Choice? { needsSetup ? (keepsAwake ? .whenIdle : .system) : choice }
}

struct ComputerSleepPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var pending: ComputerSleep.Choice?
    @State private var failure: String?

    var body: some View {
        let view = settings.value
        let sleep = ComputerSleep(view)
        SettingsPageScaffold(title: "Computer sleep", question: "When can it sleep?", ask: .computer) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                if view == nil {
                    ReadWait(state: settings[""])
                } else {
                    ComputerSleepChoice(
                        sleep: sleep, pending: pending, failure: failure, choose: choose
                    ) {
                        ComputerStepButton(
                            step: "power", title: "Finish on your computer", isWaiting: sleep.isWaiting)
                    }
                    .disabled(life.isOutOfReach)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    if let never = view?.setting("host.neverSleep") {
                        SettingsLiveSwitch(
                            setting: never,
                            detail: sleep.needsSetup ? "Setup not finished" : "Even with the lid closed",
                            isFlagged: sleep.needsSetup)
                    }
                    if let keep = view?.setting("agentService.keepAwake") {
                        SettingsLiveSwitch(
                            setting: keep,
                            detail: sleep.inEffect == .never ? "Already covered by Never sleep" : nil)
                    }
                }
            }
        }
        .task { await life.refreshSettings() }
    }

    /// Sets the two switches his choice stands for, asking first when Never goes off. One choice at a time: the next
    /// starts from where these two switches end.
    private func choose(_ choice: ComputerSleep.Choice) {
        guard pending == nil, choice != ComputerSleep(settings.value).choice,
            let never = settings.value?.setting("host.neverSleep")
        else { return }
        let isNever = choice == .never
        let write: (Bool) -> Void = { confirmed in
            (pending, failure) = (choice, nil)
            Task {
                if never.value.isOn != isNever {
                    failure = await life.changeSetting(never, to: .bool(isNever), confirmed: confirmed).refusal
                }
                // Read again: the first write's read may have changed it.
                if failure == nil, !isNever, let keep = settings.value?.setting("agentService.keepAwake"),
                    keep.value.isOn != (choice == .whenIdle)
                {
                    failure = await life.changeSetting(keep, to: .bool(choice == .whenIdle), confirmed: false)
                        .refusal
                }
                pending = nil
            }
        }
        if never.value.isOn == isNever {
            write(false)
        } else {
            door.change(never, to: .bool(isNever), write: write)
        }
    }
}

/// The choice and the day it makes.
struct ComputerSleepChoice<Setup: View>: View {
    let sleep: ComputerSleep
    var pending: ComputerSleep.Choice?
    var failure: String?
    let choose: (ComputerSleep.Choice) -> Void
    @ViewBuilder let setup: Setup

    var body: some View {
        let shown = pending ?? sleep.inEffect
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ChoiceSelector(
                    label: "When it can sleep", choices: ComputerSleep.Choice.allCases.map { ($0, $0.title) },
                    selection: pending ?? sleep.choice, choose: choose)
                if sleep.choice == nil {
                    Text("Unknown").font(.line).foregroundStyle(Palette.muted)
                }
                if let exception = sleep.exception {
                    Text(exception).font(.line).foregroundStyle(Palette.muted)
                }
                SettingsFailure(text: failure)
            }
            if sleep.needsSetup {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    SettingsFailure(text: "Setup not finished. Until then it can still sleep.")
                    setup
                }
            }
            if let shown {
                let hours = 24 - shown.asleep.count
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    ExampleFigure(
                        caption: sleep.needsSetup && pending == nil ? "Example, as it is now" : "Example",
                        figure: "Available \(hours) of 24 hours",
                        spoken: "On \(shown.title), Life could be available \(hours) of 24 hours."
                    ) { DayBars(asleep: shown.asleep) }
                    if shown != .never {
                        Text("While asleep, Life can’t listen, answer or remind you.").font(.line)
                            .foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }
}

/// A day in 24 bars, the hours asleep low and grey.
private struct DayBars: View {
    let asleep: Set<Int>

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            HStack(alignment: .bottom, spacing: Metrics.Spacing.tight) {
                ForEach(0..<24, id: \.self) { hour in
                    let isAsleep = asleep.contains(hour)
                    RoundedRectangle(cornerRadius: Metrics.Spacing.tight, style: .continuous)
                        .fill(isAsleep ? Palette.frame : Palette.fg)
                        .frame(height: Metrics.Settings.hours * (isAsleep ? Self.low : 1))
                }
            }
            .frame(height: Metrics.Settings.hours, alignment: .bottom)
            .motion(Motion.morph, value: asleep)
            HStack {
                Text("Midnight")
                Spacer()
                Text("Noon")
                Spacer()
                Text("Midnight")
            }
            .font(.line).foregroundStyle(Palette.muted)
        }
    }

    private static let low = 0.14
}

/// Opens a step on his computer, where alone it can be finished.
struct ComputerStepButton: View {
    let step: String
    let title: String
    let isWaiting: Bool
    var kind = PillStyle.Kind.filled
    @Environment(LifeStore.self) private var life
    @State private var isOpening = false
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Button(isWaiting ? "Waiting for your computer" : title, action: open)
                .buttonStyle(.pill(isWaiting ? .quiet : kind, isBusy: isOpening))
                .disabled(life.isOutOfReach)
                .accessibilityIdentifier(AID.macStep(step))
            SettingsFailure(text: failure)
        }
    }

    private func open() {
        (isOpening, failure) = (true, nil)
        Task {
            failure = await life.openMacSetupStep(step)
            isOpening = false
        }
    }
}

/// "Sleep now", asked once: only someone at the computer can wake it.
struct ComputerSleepSheet: View {
    let slept: () -> Void
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @State private var isSleeping = false
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            LaptopPicture(screen: .dark).frame(width: Metrics.Settings.sleepLaptop)
                .frame(maxWidth: .infinity).padding(.bottom, Metrics.Spacing.l)
            Text("Put your computer to sleep?").font(.settingsFigure).foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            Text("Life is paused until someone wakes it at the computer.").font(.titleLight)
                .foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            SettingsFailure(text: failure)
        }
        .sheetScroll {
            SheetHeader(close: close)
        } buttons: {
            HStack(spacing: Metrics.Spacing.s) {
                Button(PhoneCopy.cancel, action: close).buttonStyle(.pill(.quiet))
                Button("Sleep", action: sleep).buttonStyle(.pill(.filled, isBusy: isSleeping))
                    .disabled(life.isOutOfReach).accessibilityIdentifier("confirm.act")
            }
        }
        .fittedSheet()
    }

    private func sleep() {
        (isSleeping, failure) = (true, nil)
        Task {
            failure = await life.sleepHost()
            isSleeping = false
            if failure == nil {
                slept()
                close()
            }
        }
    }
}

#if DEBUG
    #Preview("Computer sleep: each choice, unfinished, unknown") {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xxl) {
                ForEach(ComputerSleep.Choice.allCases, id: \.self) { choice in
                    ComputerSleepChoice(sleep: ComputerSleep(choice: choice), choose: { _ in /* made up */ }) {
                        EmptyView()
                    }
                }
                ComputerSleepChoice(
                    sleep: ComputerSleep(
                        choice: .never, needsSetup: true, exception: "The battery is low, so it can sleep for now."),
                    failure: "Your computer didn’t answer.", choose: { _ in /* made up */ }
                ) { Button("Finish on your computer") { /* made up */  }.buttonStyle(.pill(.filled)) }
                ComputerSleepChoice(sleep: ComputerSleep(choice: nil), choose: { _ in /* made up */ }) { EmptyView() }
            }
            .padding(.horizontal, Metrics.gutter)
        }
        .background(Palette.bg)
    }
#endif
