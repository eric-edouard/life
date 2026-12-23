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
            let lock = isLocked.map { $0 ? " and locked" : " and open" } ?? ""
            return "Awake\(lock)" + (battery.map { ", \($0)% battery" } ?? "")
        }
    }
}

/// His computer: how it is, waking and sleeping it, then sleep, backup, updates and the rest.
struct ComputerPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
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
        PicturePage(title: SettingsArea.computer.title, subtitle: isLost ? "Not connected" : state.words) {
            ComputerControls(
                state: state, unlock: .now(settings.value), isOutOfReach: isLost, isUnlocking: isUnlocking,
                failure: failure, tapUnlock: { _ in tapUnlock() }
            ) {
                door.open(.computerSleepNow { isAsleep = true })
            }
        } choices: {
            ComputerRows()
        }
        .onChange(of: settings[""].loadedAt) { isAsleep = false }
        .task { await life.refreshSettings() }
        .onAppear { isShown = true }
        .onDisappear { isShown = false }
    }

    /// Asleep by his own tap, it answers nothing either: that is not a lost link.
    private var isLost: Bool { life.isOutOfReach && !isAsleep }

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

/// The computer as it is, and the two things he can do to it.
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
            ComputerStill(state: state, isOutOfReach: isOutOfReach)
            if state.power == .awake {
                GlassEffectContainer {
                    HStack(alignment: .top, spacing: Metrics.Spacing.xxl) {
                        UnlockRoundKey(
                            state: unlock, isLocked: state.isLocked == true, isBusy: isUnlocking,
                            isDisabled: isOutOfReach, act: tapUnlock)
                        RoundKey(title: "Sleep now", isDisabled: isOutOfReach, action: sleep) { Glyph(.moon) }
                            .accessibilityIdentifier("host.sleepNow")
                    }
                }
            }
            SettingsFailure(text: failure)
        }
        .frame(maxWidth: .infinity)
        .motion(Motion.standard, value: state)
    }
}

/// Sleep, backup, updates and the page with the rest.
struct ComputerRows: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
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
            title: "Connection and setup", detail: ComputerSetupPage.summary(of: view?.macSteps ?? []),
            id: AID.connectionAndSetup
        ) { door.openSettings(.connectionAndSetup) }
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
