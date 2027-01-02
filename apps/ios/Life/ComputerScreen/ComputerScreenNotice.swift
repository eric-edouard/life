import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// What stands where the screen would, while it opens and once it ended: why, and the one thing to do.
struct ComputerScreenNotice: View {
    let phase: ComputerScreenView.Phase
    let open: () -> Void
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var isTurningOn = false
    @State private var isUnlocking = false
    @State private var failure: String?

    var body: some View {
        ScrollView {
            VStack(spacing: Metrics.Spacing.l) {
                if phase == .connecting {
                    Spinner()
                    Text("Getting your computer ready…").font(.line).foregroundStyle(Palette.muted)
                } else {
                    let words = Self.words(phase)
                    VStack(spacing: Metrics.Spacing.s) {
                        Text(words.title).font(.header).foregroundStyle(Palette.fg)
                        if let line = failure ?? unlockLine ?? lockedLine ?? words.line {
                            Text(line).font(.body15).foregroundStyle(Palette.muted)
                        }
                    }
                    .multilineTextAlignment(.center)
                    if phase == .ended(.off) {
                        Button("Turn it on", action: turnOn)
                            .buttonStyle(.pill(.filled, isBusy: isTurningOn))
                            .accessibilityIdentifier(AID.computerScreenOpen)
                    } else if canUnlock {
                        Button("Unlock", action: unlock)
                            .buttonStyle(.pill(.filled, isBusy: isUnlocking))
                            .accessibilityIdentifier(AID.computerScreenOpen)
                    } else if phase != .ended(.unsupported) {
                        if needsPairing {
                            // A sheet over this cover: closed, he is back here.
                            Button(GlanceCopy.pairAgain) { door?.open(.settings(.root(.phone(.pair))), zoom: .system) }
                                .buttonStyle(.pill(.filled))
                        }
                        if needsUpdate {
                            Button(PhoneCopy.openUpdates) { door?.openUpdates() }.buttonStyle(.pill(.filled))
                        }
                        if phase == .ended(.permission), let step = settings.value?.macStep("computer_screen") {
                            ComputerStepButton(
                                step: step.id, title: "Set up on your computer", isWaiting: step.status == .waiting)
                        }
                        // A pairing that ended can't open it, however often he tries.
                        if phase != .ended(.revoked) {
                            Button(PhoneCopy.tryAgain, action: open)
                                .buttonStyle(
                                    .pill(
                                        phase == .ended(.permission) || needsPairing || needsUpdate ? .quiet : .filled)
                                )
                                .accessibilityIdentifier(AID.computerScreenOpen)
                        }
                    }
                }
            }
            .padding(.horizontal, Metrics.gutter)
            .padding(.vertical, Metrics.Spacing.l)
            .frame(maxWidth: Metrics.cardReadingWidth)
            .frame(maxWidth: .infinity)
        }
        // Centred while it fits; large text in a short window scrolls from its first word.
        .defaultScrollAnchor(.center, for: .alignment)
        .scrollBounceBehavior(.basedOnSize)
        .task(id: phase) {
            failure = nil
            if phase == .ended(.locked), settings.value == nil {
                await settingsActions.refreshSettings()
            }
        }
    }

    private var needsPairing: Bool { phase == .ended(.revoked) || phase == .unknownPhone }

    private var needsUpdate: Bool { if case .needsUpdate = phase { true } else { false } }

    private var canUnlock: Bool {
        let state = settingsActions.unlockState(for: settings.value)
        return phase == .ended(.locked) && (state.isReady || state.needsPassword)
    }

    private var unlockLine: String? {
        canUnlock ? settingsActions.unlockPhase.caption : nil
    }

    /// Where this phone can't unlock it, nor be set up to.
    private var lockedLine: String? {
        phase == .ended(.locked) && !canUnlock ? "Unlock it at the computer to see its screen." : nil
    }

    private func unlock() {
        guard !isUnlocking else { return }
        (isUnlocking, failure) = (true, nil)
        Task {
            defer { isUnlocking = false }
            switch await settingsActions.unlockHostOutcome() {
            // Opened meanwhile, what this page says is old: its screen can show.
            case .unlocked, .alreadyOpen: open()
            case .cancelled: break
            case .failed(let why, _): failure = why
            }
        }
    }

    /// The same switch as "Screen on your phone" on his computer's page.
    private func turnOn() {
        (isTurningOn, failure) = (true, nil)
        Task {
            failure = await settingsActions.turnOnScreenOnPhone()
            if failure == nil { open() }
            isTurningOn = false
        }
    }

    /// Why it ended, in his words (pure).
    static func words(_ phase: ComputerScreenView.Phase) -> (title: String, line: String?) {
        switch phase {
        case .connecting, .live: ("", nil)
        case .unknownPhone:
            ("Your computer doesn’t know this iPhone right now", "Pair again to see its screen.")
        case .needsUpdate(let why): ("Update Life first", why)
        case .lost(let why): ("Your computer’s screen is gone", why)
        case .ended(let why):
            switch why {
            case .another: ("Open on another phone", "Your computer shows its screen on one phone at a time.")
            case .closed, .expired: ("Closed while you were away", nil)
            case .failed: ("Your computer couldn’t show its screen", nil)
            case .locked: ("Your computer is locked", "Unlock it to see its screen.")
            case .noDisplay: ("Your computer has no display on", "Connect a display or wake your computer.")
            case .off: ("See my computer is off", "Turn it on to see its screen and use it from here.")
            case .permission:
                (
                    "Let Life see your computer’s screen",
                    "On your computer, open System Settings, then Privacy & Security, then Screen & System Audio Recording, and turn on Life."
                )
            case .revoked: ("This iPhone is no longer paired", "Pair again to see your computer’s screen.")
            case .stopped: ("Stopped on your computer", nil)
            case .unsupported:
                (
                    "This computer can’t show its screen",
                    "A Windows computer needs graphics that can make HEVC video. Try its newest graphics driver."
                )
            }
        }
    }
}
