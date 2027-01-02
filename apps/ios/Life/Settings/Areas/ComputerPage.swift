import LifeActions
import LifeNavigation
import LifeReadState
import LifeThreadState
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
    /// Nil where Life can't tell or nothing read yet.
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
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.isTopLayer) private var isTopLayer
    @Environment(LifeStore.self) private var life
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(LifeThread.self) private var thread
    @Environment(OutsideThreadDoor.self) private var door
    /// Sleep went from this page and nothing has answered since.
    @State private var isAsleep = false

    /// The sheet over this page that a setting is changed in.
    static func cover(of key: String) -> OutsideThread? {
        switch key {
        case "backup": .computerBackup
        case "encryption": .computerEncryption
        case SettingsMap.unlockFromPhone: .computerUnlock
        default: nil
        }
    }

    var body: some View {
        PicturePage(
            title: SettingsArea.computer.title,
            subtitle: isLost ? disconnected : state.words,
            isWide: true, place: .computer
        ) {
            // Asleep by his own tap, nothing is wrong.
            if !isAsleep { OwnAlertCard(thing: .computer, except: .leftTyped) }
        } picture: {
            VStack(spacing: Metrics.Spacing.xl) {
                ComputerControls(
                    state: state, unlock: life.unlock.state(settings.value),
                    canUnlock: PhoneServices.canUnlockComputer, isOutOfReach: isLost,
                    phase: life.unlock.phase, trouble: life.unlock.trouble,
                    isLeftTyped: life.unlock.memory.isLeftTyped, tapUnlock: tapUnlock,
                    manageUnlock: { door.open(.computerUnlock, zoom: .system) }, takeWayOn: takeWayOn
                ) {
                    door.open(.computerSleepNow { isAsleep = true }, zoom: .system)
                }
                if state.power != .asleep {
                    ComputerLoadParts(load: life.computerLoadStore[""].value, ask: askAboutLoad)
                }
            }
        } choices: {
            ComputerRows(screenWindows: life.screenTodayStore.value?.count)
        }
        .onChange(of: settings[""].loadedAt) { isAsleep = false }
        .task { await life.refreshSettings() }
        .task { await followLoad() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, life.unlock.trouble == .noBiometry { life.unlock.dismiss() }
        }
        .onChange(of: verticalSizeClass) { _, sizeClass in
            // Rotating sideways on an unlocked computer opens full-screen Mac control immediately (phone only).
            if PhoneServices.canUnlockComputer, sizeClass == .compact, isTopLayer,
                door.isUncovered(.area(.computer)),
                state.power == .awake, state.isLocked == false,
                settings.value?.setting(SettingsMap.screenOnPhone)?.value.isOn == true
            {
                door.open(.computerScreen(), zoom: .system)
            }
        }
        // Something only the computer can allow or take away: the sheet shows it (phone only).
        .onChange(of: life.unlock.gate) { _, gate in
            if PhoneServices.canUnlockComputer, gate != nil { door.open(.computerUnlock, zoom: .system) }
        }
        .onDisappear { life.unlock.dismiss() }
    }

    private func tapUnlock() {
        switch life.unlock.state(settings.value) {
        case .ready(_, isOpen: false): unlock()
        case .noBiometry: life.unlock.show(.noBiometry)
        default: door.open(.computerUnlock, zoom: .system)
        }
    }

    private func unlock() {
        Task { _ = await life.unlockHostOutcome() }
    }

    /// The one way on from what went wrong.
    private func takeWayOn(_ trouble: UnlockTrouble) {
        life.unlock.dismiss()
        switch trouble.way {
        case .typeAgain: door.open(.computerUnlock, zoom: .system)
        case .tryAgain: unlock()
        case .done: break
        case .seeWhatToCheck: door.open(.reachComputer, zoom: .system)
        }
    }

    private func askAboutLoad(_ prompt: String) {
        let screen = MainSessionScreen(open: SettingsAsk.computer.screen, tab: "settings")
        guard thread.ask(prompt, screen: screen) != nil else { return }
        thread.scroll.go(.bottom)
        door.closeAll(in: .life)
    }

    /// The load is a sample a minute: read as often while this page is in front.
    private func followLoad() async {
        while !Task.isCancelled {
            async let load: Void = life.refreshComputerLoad()
            async let screen = life.rereadScreenToday()
            _ = await (load, screen)
            do { try await Task.sleep(for: .seconds(60)) } catch { return }
        }
    }

    /// Asleep by his own tap, it answers nothing either: that is not a lost link.
    private var disconnected: String {
        if settings.value?.storageEncryption?.state == "encrypting",
            let read = settings.confirmedAt(), Date.now.timeIntervalSince(read) < 3600
        {
            return "Encrypting. Life comes back by itself."
        }
        return hostUpdates.isUpdatingComputer ? "Updating" : "Not connected"
    }

    private var isLost: Bool { life.isOutOfReach && !isAsleep }

    private var state: ComputerState {
        if isAsleep { return ComputerState(power: .asleep) }
        guard !life.isOutOfReach, let view = settings.value else { return ComputerState() }
        return ComputerState(
            power: .awake, isLocked: view.hostScreen?.isLocked ?? view.hostUnlock?.isLocked,
            battery: view.hostPower?.battery)
    }
}

/// The computer as it is, and the two things he can do to it.
struct ComputerControls: View {
    let state: ComputerState
    let unlock: UnlockState
    var canUnlock = true
    var isOutOfReach = false
    var phase = UnlockStore.Phase.idle
    var trouble: UnlockTrouble?
    var isLeftTyped = false
    let tapUnlock: () -> Void
    var manageUnlock: (() -> Void)?
    var takeWayOn: (UnlockTrouble) -> Void = { _ in /* nothing to take in a picture */ }
    let sleep: () -> Void
    @Environment(\.accessibilityReduceMotion) private var isStill
    @Environment(\.dynamicTypeSize) private var typeSize
    /// The key has left its button: the keys stay until it is home, so it has somewhere to come back to.
    @State private var isKeyAway = false
    @State private var flight = 0.0
    @State private var teeth = 1.0
    @State private var refusals = 0
    @State private var flights = 0

    /// The drawing's times. Reduce Motion takes the movement away, never anything he reads.
    private static let there = Animation.timingCurve(0.45, 0, 0.25, 1, duration: 0.4)
    private static let home = Animation.timingCurve(0.4, 0, 0.3, 1, duration: 0.42)
    /// The keyhole says no before the key comes home.
    private static let refusal = 0.33

    private var showsKeysBeside: Bool {
        state.power == .awake && !(isLeftTyped && !isKeyAway) && !(trouble != nil && !isKeyAway)
            && !typeSize.isAccessibilitySize
    }

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            if showsKeysBeside {
                HStack(alignment: .center, spacing: Metrics.Spacing.content) {
                    ComputerStill(
                        state: state, isOutOfReach: isOutOfReach, lock: lock, isUnlocking: isUnlocking,
                        isBesideKeys: true
                    )
                    .frame(maxWidth: .infinity)
                    GlassEffectContainer {
                        VStack(spacing: Metrics.Spacing.content) {
                            if canUnlock { unlockKey }
                            sleepKey
                        }
                    }
                    .frame(width: Metrics.Settings.roundKeyColumn)
                }
            } else {
                ComputerStill(state: state, isOutOfReach: isOutOfReach, lock: lock, isUnlocking: isUnlocking)
            }
            // The red card and what went wrong stand in the keys' place, reachable or not.
            if state.power == .awake, let caption = phase.caption {
                Text(caption).font(.lineStrong).foregroundStyle(phase == .unlocked ? Palette.ok : Palette.muted)
            }
            if isLeftTyped && !isKeyAway {
                SettingsAlertCard(alert: .leftTyped, isOwn: true)
            } else if let trouble, !isKeyAway {
                UnlockTroubleBlock(trouble: trouble) { takeWayOn(trouble) }
            } else if state.power == .awake, !showsKeysBeside {
                GlassEffectContainer {
                    HStack(alignment: .top, spacing: Metrics.Spacing.xl) {
                        if canUnlock { unlockKey }
                        sleepKey
                    }
                }
            }
        }
        .frame(maxWidth: .infinity)
        .motion(Motion.standard, value: state)
        .motion(Motion.standard, value: phase)
        .motion(Motion.standard, value: trouble)
        .motion(Motion.standard, value: isKeyAway)
        .overlayPreferenceValue(UnlockFlightAnchors.self) { anchors in
            GeometryReader { space in
                if !isStill, let key = anchors.key, let laptop = anchors.laptop {
                    UnlockFlyingKey(progress: flight, teeth: teeth, key: space[key], laptop: space[laptop])
                        .opacity(isKeyAway ? 1 : 0)
                }
            }
            .allowsHitTesting(false)
        }
        .onChange(of: phase, initial: true) { _, _ in fly() }
    }

    private var unlockKey: some View {
        UnlockRoundKey(
            state: unlock, phase: phase, isDisabled: isOutOfReach, isKeyAway: isKeyAway, manage: manageUnlock,
            act: tapUnlock
        )
        .allowsHitTesting(phase == .idle || phase == .unlocked)
    }

    private var sleepKey: some View {
        RoundKey(title: "Sleep now", isDisabled: isOutOfReach, action: sleep) { Glyph(.moon) }
            .accessibilityIdentifier("host.sleepNow")
    }

    /// The key follows the try and never leads it: it leaves as the password goes, and comes home only on an answer that
    /// left the lock shut.
    private func fly() {
        switch phase {
        case .sending:
            // Behind the red card there is no key to send.
            guard !isStill, !isKeyAway, !isLeftTyped else { return }
            flights += 1
            (isKeyAway, teeth) = (true, 1)
            withAnimation(Self.there) { flight = 1 }
        case .idle where isKeyAway && (trouble != nil || isLeftTyped):
            flights += 1
            let current = flights
            let wait = trouble == .wrong ? Self.refusal : 0
            if trouble == .wrong {
                refusals += 1
                withAnimation(.easeOut(duration: 0.26).delay(wait)) { teeth = 0 }
            }
            withAnimation(Self.home.delay(wait)) {
                flight = 0
            } completion: {
                if current == flights { isKeyAway = false }
            }
        case .idle:
            flights += 1
            (isKeyAway, flight) = (false, 0)
        case .looking, .confirming, .unlocked: break
        }
    }

    private var isUnlocking: Bool {
        if phase.isSending || phase == .unlocked || isKeyAway || isLeftTyped { return true }
        return switch trouble {
        case nil, .faceChanged, .noBiometry: false
        default: true
        }
    }

    private var lock: LockFace {
        let isOpen = phase == .unlocked || trouble == .alreadyOpen && !isKeyAway
        return LockFace(
            isOpen: isOpen, isSlot: phase.isSending, isDimmed: trouble == .outOfReach,
            isTyped: isLeftTyped && !phase.isSending,
            refusals: refusals)
    }
}

/// Sleep, backup, updates and the page with the rest.
struct ComputerRows: View {
    /// Windows Life read on its screen today; nil before any read.
    let screenWindows: Int?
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
            detail: sleep.line ?? "Unknown", id: AID.settingsRow("host.neverSleep"),
            zooming: { door.openSettings(.computerSleep, zoom: .from($0)) }
        )
        if let speechModels = view?.speechModels {
            SpeechModelsRow(state: speechModels) {
                door.open(.computerSpeechModels, zoom: .system)
            }
        }
        let backup = ComputerBackup(view)
        SettingsRowButton(
            title: "Backup", detail: backup.words, isFlagged: backup.needsHim, id: AID.settingsRow("backup"),
            zooming: { door.open(.computerBackup, zoom: .from($0)) }
        )
        SettingsRowButton(
            title: "Encryption", detail: view?.storageEncryption?.words ?? "Unknown",
            id: AID.settingsRow("encryption"), detailColor: view?.storageEncryption?.statusColor,
            zooming: { door.open(.computerEncryption, zoom: .from($0)) }
        )
        SettingsRowButton(
            title: "Updates", detail: hostUpdates.trailingSettingsSummary,
            isFlagged: hostUpdates.needsRecoveryAttention, id: AID.settingsRow("updateChecks"),
            zooming: { door.openSettings(.updates, zoom: .from($0)) }
        )
        if let remembers = view?.setting(SettingsMap.remembersScreen) {
            RememberedScreenRow(
                setting: remembers,
                screen: RememberedScreen(
                    view, windows: screenWindows, system: ComputerSystem(hostUpdates.platform)))
        }
        if let transcriber = view?.setting(SettingsMap.transcriber) {
            SettingsRowButton(
                title: transcriber.label, detail: SpeechPlace.now(transcriber), id: AID.settingsRow(transcriber.key),
                zooming: { door.openSettings(.speechToText, zoom: .from($0)) }
            )
        }
        namedPlaceRow {
            let setup = ComputerSetup(view, integrations: integrations.value)
            SettingsRowButton(
                title: SettingsArea.computer.placeTitle, detail: setup.summary, isFlagged: setup.hasStopped,
                id: AID.connectionAndSetup,
                zooming: { door.openSettings(.connectionAndSetup, zoom: .from($0)) }
            )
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
