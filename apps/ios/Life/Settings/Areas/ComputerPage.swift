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
    @State private var failure: String?

    /// The sheet over this page that a setting is changed in.
    static func cover(of key: String) -> OutsideThread? {
        switch key {
        case "backup": .computerBackup
        case "updateChecks", "agentService.autoUpdateProviders": .computerUpdates
        default: nil
        }
    }

    var body: some View {
        let view = settings.value
        SettingsPageScaffold(title: SettingsArea.computer.title, question: state.words, ask: .computer) {
            ComputerControls(
                state: state, isOutOfReach: life.isOutOfReach, isUnlocking: isUnlocking, failure: failure,
                unlock: unlock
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
    }

    private var state: ComputerState {
        if isAsleep { return ComputerState(power: .asleep) }
        guard !life.isOutOfReach, let view = settings.value else { return ComputerState() }
        return ComputerState(
            power: .awake, isLocked: view.hostUnlock?.isLocked, battery: view.hostPower?.battery)
    }

    /// Unlocks when this iPhone may; else opens where that is set up.
    private func unlock() {
        guard let view = settings.value, let held = view.hostUnlock,
            view.setting("host.unlockFromPhone")?.value.isOn == true,
            case .ready = UnlockSetup.state(of: held)
        else {
            door.openSettings(.more(.computer))
            return
        }
        (isUnlocking, failure) = (true, nil)
        Task {
            failure = await life.unlockHost()
            isUnlocking = false
        }
    }
}

/// The computer drawn as it is, and the two things he can do to it.
struct ComputerControls: View {
    let state: ComputerState
    var isOutOfReach = false
    var isUnlocking = false
    var failure: String?
    let unlock: () -> Void
    let sleep: () -> Void

    var body: some View {
        VStack(spacing: Metrics.Spacing.xl) {
            LaptopPicture(screen: state.screen).frame(maxWidth: Metrics.Settings.computer)
            if state.power == .asleep {
                Text("Wake it at the computer.").font(.line).foregroundStyle(Palette.muted)
            } else if state.power == .awake {
                GlassEffectContainer {
                    HStack(alignment: .top, spacing: Metrics.Spacing.xxl) {
                        if state.isLocked == true {
                            RoundKey(
                                title: "Unlock", isMain: true, isBusy: isUnlocking, isDisabled: isOutOfReach,
                                action: unlock
                            ) { Glyph(.unlock) }
                            .accessibilityIdentifier("host.unlock.now")
                        }
                        RoundKey(title: "Sleep now", isDisabled: isOutOfReach, action: sleep) { Glyph(.moon) }
                            .accessibilityIdentifier("host.sleepNow")
                    }
                }
            }
            SettingsFailure(text: failure)
        }
        .frame(maxWidth: .infinity)
        .padding(.bottom, Metrics.Spacing.l)
        .motion(Motion.standard, value: state)
    }
}

/// A round floating key with its name under it. The main one is filled.
private struct RoundKey<Mark: View>: View {
    let title: String
    var isMain = false
    var isBusy = false
    var isDisabled = false
    let action: () -> Void
    @ViewBuilder let mark: Mark

    var body: some View {
        Button(action: action) {
            VStack(spacing: Metrics.Spacing.s) {
                Group { if isBusy { Spinner() } else { mark } }
                    .foregroundStyle(isMain ? Palette.on : Palette.fg)
                    .opacity(isDisabled ? Metrics.Opacity.dim : 1)
                    .frame(width: Metrics.Settings.roundKey, height: Metrics.Settings.roundKey)
                    .glassEffect(
                        (isMain ? Glass.regular.tint(Palette.fg) : .control).interactive(!isDisabled), in: .circle)
                Text(title).font(.lineStrong).foregroundStyle(isDisabled ? Palette.muted : Palette.fg)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(isDisabled || isBusy)
        .accessibilityLabel(title)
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

/// Computer's More, after its switches: what Unlock from iPhone still needs, and Developer once he shows it.
struct ComputerMoreEnd: View {
    let unlock: SettingsView.HostUnlock?
    @AppStorage(DeveloperPage.shownKey) private var isDeveloperShown = false
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        if let unlock, settings.value?.setting("host.unlockFromPhone")?.value.isOn == true {
            UnlockSetup(unlock: unlock)
        }
        if isDeveloperShown {
            SettingsRowButton(title: "Developer", detail: "For building and testing Life") {
                door.openSettings(.developer)
            }
        }
    }
}

/// What still stands between this iPhone and unlocking his computer; nothing once it can.
struct UnlockSetup: View {
    let unlock: SettingsView.HostUnlock
    @Environment(LifeStore.self) private var life
    @State private var isSending = false
    @State private var failure: String?

    @MainActor static func state(of unlock: SettingsView.HostUnlock) -> UnlockState {
        UnlockState.of(
            unlock, myCode: UnlockKey.kept().map { HostUnlock.shortCodeOf(UnlockKey.publicKeyOf($0)) },
            hasEnclave: UnlockKey.isAvailable)
    }

    var body: some View {
        let state = Self.state(of: unlock)
        if let words = Self.words(state) {
            SettingsFactRow(title: words.title, detail: words.detail, isFlagged: words.isFlagged) {
                if state == .sendKey || state == .otherKey {
                    GlassKey(title: isSending ? "Sending" : "Set up", isDisabled: isSending || life.isOutOfReach) {
                        send()
                    }
                    .accessibilityIdentifier("host.unlock.setUp")
                }
            }
            SettingsFailure(text: failure)
        }
    }

    static func words(_ state: UnlockState) -> (title: String, detail: String?, isFlagged: Bool)? {
        switch state {
        case .ready: nil
        case .noEnclave: ("Needs an iPhone with Face ID", nil, false)
        case .broken: ("Unlock needs a fix", "Open Life on your computer to repair it.", true)
        case .sendKey: ("Use this iPhone", "Then approve it on your computer.", false)
        case .approveOnMac(let code):
            ("Approve on your computer", "Its password prompt shows \(code). Check it matches.", false)
        case .otherKey: ("Your computer trusts another key", "Not this iPhone’s. Set up again if it should be.", true)
        }
    }

    private func send() {
        (isSending, failure) = (true, nil)
        Task {
            failure = await life.sendUnlockKey()
            isSending = false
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
                    ComputerControls(state: state, unlock: { /* made up */  }, sleep: { /* made up */  })
                }
                ComputerControls(
                    state: ComputerState(power: .awake, isLocked: true), failure: "Your computer stayed locked.",
                    unlock: { /* made up */  }, sleep: { /* made up */  })
            }
            .padding(.horizontal, Metrics.gutter)
        }
        .background(Palette.bg)
    }
#endif
