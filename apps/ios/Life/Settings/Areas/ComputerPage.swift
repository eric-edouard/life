import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

extension SettingsAsk {
    static let computer = SettingsAsk(
        screen: "settings/computer", examples: ["Let it sleep at night", "Turn off my backups"])
}

/// What the phone knows of his computer now. What no read says is `unknown`, never guessed.
struct ComputerState: Equatable {
    enum Power: Equatable { case awake, asleep, unknown }

    var power = Power.unknown
    /// Nil where Life can't tell: Windows, or nothing read yet.
    var isLocked: Bool?
    var battery: Int?

    var words: String {
        switch power {
        case .asleep: return "Asleep"
        case .unknown: return "State unknown"
        case .awake:
            let lock = isLocked.map { $0 ? " and locked" : " and unlocked" } ?? ""
            return "Awake\(lock)" + (battery.map { ", \($0)% battery" } ?? "")
        }
    }

    var screen: LaptopPicture.Screen { power != .awake ? .dark : isLocked == true ? .locked : .life }
}

/// His computer: how it is, waking and sleeping it, then sleep, backup, updates and the rest.
struct ComputerPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(OutsideThreadDoor.self) private var door
    /// Sleep went from this page and nothing has answered since.
    @State private var isAsleep = false
    @State private var isUnlocking = false
    @State private var isShown = false
    @State private var failure: String?

    /// The sheet over this page that a setting is changed in.
    static func cover(of key: String) -> OutsideThread? {
        switch key {
        case "backup": .computerBackup
        case SettingsMap.unlockFromPhone: .computerUnlock
        case "updateChecks", "agentService.autoUpdateProviders": .computerUpdates
        default: nil
        }
    }

    var body: some View {
        let view = settings.value
        SettingsPageScaffold(title: SettingsArea.computer.title, question: state.words, ask: .computer) {
            ComputerControls(
                state: state, unlock: .now(view), isOutOfReach: life.isOutOfReach, isUnlocking: isUnlocking,
                failure: failure, tapUnlock: { _ in tapUnlock() }
            ) {
                door.open(.computerSleepNow { isAsleep = true })
            }
            SettingsRowButton(
                title: "See my computer", detail: "Its screen, to tap and type from here", id: AID.computerScreenRow
            ) { door.open(.computerScreen) }
            .disabled(life.isOutOfReach)
            AreaSettingLine(key: SettingsMap.screenOnPhone)
            let sleep = ComputerSleep(view)
            SettingsRowButton(
                title: "Computer sleep",
                detail: sleep.needsSetup ? "Setup not finished" : sleep.choice?.title ?? "Unknown",
                isFlagged: sleep.needsSetup, id: AID.settingsRow("host.neverSleep")
            ) { door.openSettings(.computerSleep) }
            let backup = ComputerBackup(view)
            SettingsRowButton(
                title: "Backup", detail: backup.words, isFlagged: backup.needsHim, id: AID.settingsRow("backup")
            ) { door.open(.computerBackup) }
            SettingsRowButton(
                title: "Updates", detail: hostUpdates.trailingSettingsSummary,
                isFlagged: hostUpdates.needsRecoveryAttention, id: AID.settingsRow("updateChecks")
            ) { door.open(.computerUpdates) }
            SettingsRowButton(
                title: "More", detail: "Connection, setup, open at login",
                id: AID.settingsMore(SettingsArea.computer.rawValue)
            ) { door.openSettings(.more(.computer)) }
        }
        .onChange(of: settings[""].loadedAt) { isAsleep = false }
        .task { await life.refreshSettings() }
        .onAppear { isShown = true }
        .onDisappear { isShown = false }
    }

    private var state: ComputerState {
        if isAsleep { return ComputerState(power: .asleep) }
        guard !life.isOutOfReach, let view = settings.value else { return ComputerState() }
        return ComputerState(
            power: .awake, isLocked: view.hostUnlock?.isLocked, battery: view.hostPower?.battery)
    }

    /// Face ID at once, or the sheet that sets it up: never another page.
    private func tapUnlock() {
        failure = nil
        Task {
            defer { isUnlocking = false }
            let tap = await UnlockState.freshTap {
                (.now(settings.value), settings.value?.hostUnlock?.isLocked == true)
            } reread: {
                isUnlocking = true
                _ = await life.rereadUnlock()
            }
            // He may have left while it was read.
            guard isShown else { return }
            guard tap == .unlock else {
                door.open(.computerUnlock)
                return
            }
            isUnlocking = true
            failure = await life.unlockHost()
        }
    }
}

/// The computer drawn as it is, and the two things he can do to it.
struct ComputerControls: View {
    let state: ComputerState
    let unlock: UnlockState
    var isOutOfReach = false
    var isUnlocking = false
    var failure: String?
    let tapUnlock: (UnlockState.Tap) -> Void
    let sleep: () -> Void

    var body: some View {
        VStack(spacing: Metrics.Spacing.xl) {
            LaptopPicture(screen: state.screen).frame(maxWidth: Metrics.Settings.computer)
            if state.power == .asleep {
                Text("Wake it at the computer.").font(.line).foregroundStyle(Palette.muted)
            } else if state.power == .awake {
                GlassEffectContainer {
                    HStack(alignment: .top, spacing: Metrics.Spacing.xxl) {
                        UnlockRoundKey(
                            state: unlock, isLocked: state.isLocked == true, isBusy: isUnlocking,
                            isDisabled: isOutOfReach, act: tapUnlock)
                        RoundKey(title: "Sleep now", isDisabled: isOutOfReach, action: sleep) { Glyph(.moon) }
                            .accessibilityIdentifier("host.sleepNow")
                    }
                }
            } else if isOutOfReach {
                Text("This phone can’t reach your computer.").font(.line).foregroundStyle(Palette.muted)
            }
            SettingsFailure(text: failure)
        }
        .frame(maxWidth: .infinity)
        .padding(.bottom, Metrics.Spacing.l)
        .motion(Motion.standard, value: state)
    }
}

/// Computer's More, before its switches: the pages with no setting of their own.
struct ComputerMoreRows: View {
    let view: SettingsView
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let mark = life.link.mark
        SettingsRowButton(
            title: "Connection", detail: mark.word, isFlagged: mark.glyph == .flag,
            id: AID.settingsSection("devicesAndPairing")
        ) { door.openSettings(.phone(.connection)) }
        SettingsRowButton(title: "Computer setup", detail: ComputerSetupPage.summary(of: view.macSteps)) {
            door.openSettings(.computerSetup)
        }
        ForEach(SettingsMap.newSections(in: view)) { section in
            SettingsRowButton(title: section.title, id: AID.settingsSection(section.id)) {
                door.openSettings(.section(section.id))
            }
        }
    }
}

/// Computer's More, after its switches: Developer, once he shows it.
struct ComputerMoreEnd: View {
    @AppStorage(DeveloperPage.shownKey) private var isDeveloperShown = false
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        if isDeveloperShown {
            SettingsRowButton(title: "Developer", detail: "For building and testing Life") {
                door.openSettings(.developer)
            }
        }
    }
}

#if DEBUG
    #Preview("Computer: locked, unlocked, asleep, unknown") {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                ForEach(
                    [
                        ComputerState(power: .awake, isLocked: true, battery: 82),
                        ComputerState(power: .awake, isLocked: false), ComputerState(power: .asleep), ComputerState(),
                    ], id: \.words
                ) { state in
                    Text(state.words).font(.titleLight).foregroundStyle(Palette.muted)
                    ComputerControls(
                        state: state, unlock: .ready, tapUnlock: { _ in /* made up */ }, sleep: { /* made up */  })
                }
                ComputerControls(
                    state: ComputerState(power: .awake, isLocked: true), unlock: .ready,
                    failure: "Your computer stayed locked.", tapUnlock: { _ in /* made up */ },
                    sleep: { /* made up */  })
                ComputerControls(
                    state: ComputerState(), unlock: .ready, isOutOfReach: true, tapUnlock: { _ in /* made up */ },
                    sleep: { /* made up */  })
            }
            .padding(.horizontal, Metrics.gutter)
        }
        .background(Palette.bg)
    }
#endif
