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
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var isUnlocking = false
    @State private var isTurningOn = false
    @State private var failure: String?

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            if phase == .connecting {
                Spinner()
                Text("Opening your computer…").font(.line).foregroundStyle(Palette.muted)
            } else {
                let words = Self.words(phase)
                VStack(spacing: Metrics.Spacing.s) {
                    Text(words.title).font(.header).foregroundStyle(Palette.fg)
                    if let line = failure ?? lockedLine ?? words.line {
                        Text(line).font(.body15).foregroundStyle(Palette.muted)
                    }
                }
                .multilineTextAlignment(.center)
                if phase == .ended(.locked), let unlockTap {
                    Button(unlockTap == .unlock ? "Unlock" : "Set up Unlock") {
                        if unlockTap == .unlock { unlock() } else { door?.open(.computerUnlock) }
                    }
                    .buttonStyle(.pill(.filled, isBusy: isUnlocking))
                    .accessibilityIdentifier(AID.computerScreenUnlock)
                    // Unlocked at the computer meanwhile, its screen opens from here.
                    if unlockTap == .openSheet {
                        Button(PhoneCopy.tryAgain, action: open).buttonStyle(.pill(.quiet))
                            .accessibilityIdentifier(AID.computerScreenOpen)
                    }
                } else if phase == .ended(.off) {
                    Button("Turn it on", action: turnOn)
                        .buttonStyle(.pill(.filled, isBusy: isTurningOn))
                        .accessibilityIdentifier(AID.computerScreenOpen)
                } else if phase != .ended(.unsupported) {
                    if phase == .ended(.permission), let step = settings.value?.macStep("computer_screen") {
                        ComputerStepButton(
                            step: step.id, title: "Set up on your computer", isWaiting: step.status == .waiting)
                    }
                    Button(PhoneCopy.tryAgain, action: open)
                        .buttonStyle(.pill(phase == .ended(.permission) ? .quiet : .filled))
                        .accessibilityIdentifier(AID.computerScreenOpen)
                }
            }
        }
        .padding(.horizontal, Metrics.gutter)
        .frame(maxWidth: Metrics.cardReadingWidth)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /// What Unlock does on a locked computer; nil: only someone at the computer can.
    private var unlockTap: UnlockState.Tap? {
        let state = UnlockState.now(settings.value)
        return state == .ready || !state.steps.isEmpty ? state.tap(isLocked: true) : nil
    }

    private var lockedLine: String? {
        guard phase == .ended(.locked) else { return nil }
        return switch unlockTap {
        case .unlock: nil
        case .openSheet: "Unlocking from this iPhone isn’t set up. Finish it once at the computer."
        case nil: "Unlock it at the computer to see its screen."
        }
    }

    private func unlock() {
        (isUnlocking, failure) = (true, nil)
        Task {
            switch await life.unlockHostOutcome() {
            case .unlocked: open()
            case .cancelled: break
            case .failed(let why): failure = why
            }
            isUnlocking = false
        }
    }

    /// The same switch as "Screen on your phone" on his computer's page.
    private func turnOn() {
        (isTurningOn, failure) = (true, nil)
        Task {
            if settings.value == nil { await life.refreshSettings() }
            if let setting = settings.value?.setting("host.screenOnPhone") {
                failure = await life.changeSetting(setting, to: .bool(true), confirmed: false).refusal
                if failure == nil { open() }
            } else {
                failure = "Your computer didn’t answer. Try again."
            }
            isTurningOn = false
        }
    }

    /// Why it ended, in his words (pure).
    static func words(_ phase: ComputerScreenView.Phase) -> (title: String, line: String?) {
        switch phase {
        case .connecting, .live: ("", nil)
        case .lost(let why): ("Your computer’s screen is gone", why)
        case .ended(let why):
            switch why {
            case .another: ("Open on another phone", "Your computer shows its screen on one phone at a time.")
            case .closed, .expired: ("Closed while you were away", nil)
            case .failed: ("Your computer couldn’t show its screen", nil)
            case .locked: ("Your computer is locked", "Unlock it to see its screen.")
            case .noDisplay: ("Your computer has no display on", "Open its lid or connect a display.")
            case .off: ("See my computer is off", "Turn it on to see its screen and use it from here.")
            case .permission:
                (
                    "Let Life see your computer’s screen",
                    "On your computer, open System Settings, then Privacy & Security, then Screen & System Audio Recording, and turn on Life."
                )
            case .revoked: ("This iPhone is no longer paired", "Pair it again from your computer.")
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
