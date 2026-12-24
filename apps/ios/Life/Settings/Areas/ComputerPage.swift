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
    @Environment(\.openURL) private var openURL
    /// Sleep went from this page and nothing has answered since.
    @State private var isAsleep = false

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
            // Asleep by his own tap, nothing is wrong.
            if !isAsleep { OwnAlertCard(thing: .computer, except: .leftTyped) }
        } picture: {
            VStack(spacing: Metrics.Spacing.xl) {
                ComputerControls(
                    state: state, unlock: life.unlock.state(settings.value), isOutOfReach: isLost,
                    phase: life.unlock.phase, trouble: life.unlock.trouble,
                    isLeftTyped: life.unlock.memory.isLeftTyped, tapUnlock: tapUnlock, takeWayOn: takeWayOn
                ) {
                    door.open(.computerSleepNow { isAsleep = true })
                }
                if state.power != .asleep { ComputerLoadParts(load: life.computerLoadStore[""].value) }
            }
        } choices: {
            ComputerRows()
        }
        .onChange(of: settings[""].loadedAt) { isAsleep = false }
        .task { await life.refreshSettings() }
        .task { await followLoad() }
        // Something only the computer can allow or take away: the sheet shows it.
        .onChange(of: life.unlock.gate) { _, gate in
            if gate != nil { door.open(.computerUnlock) }
        }
        .task(id: life.unlock.phase) {
            guard life.unlock.phase == .unlocked else { return }
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
            life.unlock.dismiss()
        }
        .onDisappear { life.unlock.dismiss() }
    }

    private func tapUnlock() {
        switch life.unlock.state(settings.value) {
        case .ready(_, isOpen: false): unlock()
        case .noFaceID: life.unlock.show(.noFaceID)
        default: door.open(.computerUnlock)
        }
    }

    private func unlock() {
        Task { _ = await life.unlockHostOutcome() }
    }

    /// The one way on from what went wrong.
    private func takeWayOn(_ trouble: UnlockTrouble) {
        life.unlock.dismiss()
        switch trouble.way {
        case .typeAgain: door.open(.computerUnlock)
        case .tryAgain: unlock()
        case .done: break
        case .seeWhatToCheck: door.open(.reachComputer)
        case .openPhoneSettings:
            if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
        }
    }

    /// The load is a sample a minute: read as often while this page is in front.
    private func followLoad() async {
        while !Task.isCancelled {
            await life.refreshComputerLoad()
            do { try await Task.sleep(for: .seconds(60)) } catch { return }
        }
    }

    /// Asleep by his own tap, it answers nothing either: that is not a lost link.
    private var isLost: Bool { life.isOutOfReach && !isAsleep }

    private var state: ComputerState {
        if isAsleep { return ComputerState(power: .asleep) }
        guard !life.isOutOfReach, let view = settings.value else { return ComputerState() }
        return ComputerState(
            power: .awake, isLocked: view.hostUnlock?.isLocked, battery: view.hostPower?.battery)
    }
}

/// The computer as it is, and the two things he can do to it.
struct ComputerControls: View {
    let state: ComputerState
    let unlock: UnlockState
    var isOutOfReach = false
    var phase = UnlockStore.Phase.idle
    var trouble: UnlockTrouble?
    var isLeftTyped = false
    let tapUnlock: () -> Void
    var takeWayOn: (UnlockTrouble) -> Void = { _ in /* nothing to take in a picture */ }
    let sleep: () -> Void

    var body: some View {
        VStack(spacing: Metrics.Spacing.xl) {
            ComputerStill(state: state, isOutOfReach: isOutOfReach)
            // The red card and what went wrong stand in the keys' place, reachable or not.
            if isLeftTyped {
                SettingsAlertCard(alert: .leftTyped, isOwn: true)
            } else if let trouble {
                UnlockTroubleBlock(trouble: trouble) { takeWayOn(trouble) }
            } else if state.power == .awake {
                if let caption = phase.caption {
                    Text(caption).font(.lineStrong).foregroundStyle(phase == .unlocked ? Palette.ok : Palette.muted)
                }
                GlassEffectContainer {
                    HStack(alignment: .top, spacing: Metrics.Spacing.xl) {
                        UnlockRoundKey(state: unlock, phase: phase, isDisabled: isOutOfReach, act: tapUnlock)
                            .allowsHitTesting(phase == .idle || phase == .unlocked)
                        RoundKey(title: "Sleep now", isDisabled: isOutOfReach, action: sleep) { Glyph(.moon) }
                            .accessibilityIdentifier("host.sleepNow")
                    }
                }
            }
        }
        .frame(maxWidth: .infinity)
        .motion(Motion.standard, value: state)
        .motion(Motion.standard, value: phase)
        .motion(Motion.standard, value: trouble)
    }
}

/// Sleep, backup, updates and the page with the rest.
struct ComputerRows: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
        let sleep = ComputerSleep(view)
        LastKnownLine()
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
        let setup = ComputerSetup(view, integrations: integrations.value)
        SettingsRowButton(
            title: SettingsArea.computer.placeTitle, detail: setup.summary, isFlagged: setup.hasStopped,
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
                        state: state, unlock: .ready(isUntried: false, isOpen: false),
                        tapUnlock: { /* made up */  }, sleep: { /* made up */  })
                }
                ComputerControls(
                    state: ComputerState(), unlock: .unknown, isOutOfReach: true,
                    tapUnlock: { /* made up */  }, sleep: { /* made up */  })
            }
            .padding(.horizontal, Metrics.gutter)
        }
        .background(Palette.bg)
    }
#endif
