import LifeSettingsMeta
import LifeNavigation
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
    var power: SettingsView.HostPower?
    var isMac = false
    var isWaiting = false
    var exception: String?

    var isPluggedInOnly: Bool { power?.isPluggedInOnly == true }
    var line: String? {
        if power?.state == "stillHeld" { return "Sleep is still disabled" }
        return choice == .never && isPluggedInOnly ? "Awake while plugged in" : choice?.title
    }

    init(choice: Choice?) { self.choice = choice }

    init(_ view: SettingsView?) {
        guard let view, let never = view.setting("host.neverSleep"), !never.isUnavailable else { return }
        let keep = view.setting("agentService.keepAwake")
        let keepsAwake = keep?.value.isOn == true
        choice = never.value.isOn ? .never : keepsAwake ? .whenIdle : .system
        power = view.hostPower
        isMac = view.hostUnlock != nil || power?.hasBattery != nil
        isWaiting = view.macStep("power")?.status == .waiting
        exception =
            switch power?.state {
            case "battery": "The battery is low, so it can sleep for now."
            case "heat": "It’s too hot, so it can sleep for now."
            case "stillHeld": "Sleep is still disabled. Check before closing the lid."
            case "unplugged": "Life lets your computer sleep until it detects power."
            case "on" where power?.isHeld != true: "Life hasn’t confirmed that the computer will stay awake."
            case "on", "pluggedIn", nil: nil
            default: power?.isHeld == true ? "Another app keeps it awake now." : nil
            }
    }
}

struct ComputerSleepPage: View {
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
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
                            step: FinishStep.neverSleep.rawValue, title: "Closed lid options",
                            isWaiting: sleep.isWaiting, kind: .quiet)
                    }
                    .disabled(reachability.isOutOfReach)
                    ComputerSleepPicture(sleep: sleep, pending: pending)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    if let never = view?.setting("host.neverSleep") {
                        SettingsLiveSwitch(
                            setting: never, title: sleep.isPluggedInOnly ? "Keep awake while plugged in" : nil,
                            detail: sleep.isPluggedInOnly || sleep.power == nil
                                || (sleep.isMac && sleep.power?.hasBattery != true)
                                ? nil : "Even with the lid closed")
                    }
                    if let keep = view?.setting("agentService.keepAwake") {
                        SettingsLiveSwitch(
                            setting: keep,
                            detail: sleep.choice == .never && !sleep.isPluggedInOnly && sleep.exception == nil
                                ? "Already covered by Keep awake" : nil)
                    }
                }
            }
        }
        .task { await settingsActions.refreshSettings() }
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
                    failure = await settingsActions.changeSetting(never, to: .bool(isNever), confirmed: confirmed)
                        .refusal
                }
                // Read again: the first write's read may have changed it.
                if failure == nil, !isNever, let keep = settings.value?.setting("agentService.keepAwake"),
                    keep.value.isOn != (choice == .whenIdle)
                {
                    failure = await settingsActions.changeSetting(
                        keep, to: .bool(choice == .whenIdle), confirmed: false
                    )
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

/// The choice, and what is left to do for it.
struct ComputerSleepChoice<Setup: View>: View {
    let sleep: ComputerSleep
    var pending: ComputerSleep.Choice?
    var failure: String?
    let choose: (ComputerSleep.Choice) -> Void
    @ViewBuilder let setup: Setup

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ChoiceSelector(
                    label: "When it can sleep",
                    choices: ComputerSleep.Choice.allCases.map {
                        ($0, $0 == .never && sleep.isPluggedInOnly ? "When unplugged" : $0.title)
                    },
                    selection: pending ?? sleep.choice, choose: choose)
                if sleep.choice == nil {
                    Text("Unknown").font(.line).foregroundStyle(Palette.muted)
                }
                if let exception = sleep.exception {
                    Text(exception).font(.line).foregroundStyle(Palette.muted)
                }
                SettingsFailure(text: failure)
            }
            if sleep.choice == .never && sleep.power?.offersClosedLid == true {
                setup
            }
        }
    }
}

/// A plugged-in Mac has no fixed hours of availability.
struct ComputerSleepPicture: View {
    let sleep: ComputerSleep
    var pending: ComputerSleep.Choice?

    var body: some View {
        if sleep.power?.state == "stillHeld" {
            EmptyView()
        } else if (pending ?? sleep.choice) == .never && sleep.isPluggedInOnly {
            Text(
                sleep.power?.hasBattery == true
                    ? "The screen can turn off. Closing the lid still lets your computer sleep."
                    : "Life keeps your computer awake while plugged in. The screen can turn off."
            ).font(.line).foregroundStyle(Palette.muted)
        } else if let shown = pending ?? sleep.choice,
            shown != .never || (!sleep.isMac && sleep.power != nil && sleep.exception == nil)
        {
            let hours = 24 - shown.asleep.count
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                ExampleFigure(
                    caption: "Example",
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
    #Preview("Computer sleep: each choice, unknown") {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xxl) {
                ForEach(ComputerSleep.Choice.allCases, id: \.self) { choice in
                    ComputerSleepChoice(sleep: ComputerSleep(choice: choice), choose: { _ in /* made up */ }) {
                        EmptyView()
                    }
                    ComputerSleepPicture(sleep: ComputerSleep(choice: choice))
                }
                ComputerSleepChoice(sleep: ComputerSleep(choice: nil), choose: { _ in /* made up */ }) { EmptyView() }
            }
            .padding(.horizontal, Metrics.gutter)
        }
        .background(Palette.bg)
    }
#endif
