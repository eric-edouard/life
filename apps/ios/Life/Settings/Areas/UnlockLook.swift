import LifeActions
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Unlock on the computer's page, always there, with what it waits for. A tap unlocks, or opens what is missing.
struct UnlockRoundKey: View {
    let state: UnlockState
    var phase = UnlockStore.Phase.idle
    var isDisabled = false
    /// The key has left the button for the computer's lock.
    var isKeyAway = false
    var manage: (() -> Void)?
    let act: () -> Void

    /// The cream key: a tap unlocks now.
    private var look: RoundKey<UnlockRoundKeyMark>.Look {
        let isLive = state.canUnlockNow && !isDisabled
        return phase.isSending ? .quiet : isLive ? .filled : state.isReady ? .plain : .quiet
    }

    var body: some View {
        RoundKey(
            title: "Unlock", note: phase == .idle ? state.note : nil, look: look, isDisabled: isDisabled,
            action: act
        ) {
            UnlockRoundKeyMark(state: state, phase: phase, isKeyAway: isKeyAway)
        }
        .accessibilityIdentifier(AID.unlockNow)
        .modifier(UnlockManageMenu(isReady: state.isReady, manage: manage))
    }
}

/// Gone while the key is on its way to the computer's lock.
private struct UnlockRoundKeyMark: View {
    let state: UnlockState
    let phase: UnlockStore.Phase
    let isKeyAway: Bool

    var body: some View {
        let isGone = phase.isSending || (isKeyAway && phase != .unlocked)
        Group {
            if phase == .looking && PhoneBiometry.current.sensor == .touch {
                Image(systemName: "touchid")
            } else {
                Glyph(
                    phase == .looking
                        ? .faceID
                        : state.isOpen ? .unlock : state.isReady ? .key : .blankKey)
            }
        }
        .opacity(isGone ? 0 : 1)
        .motion(Motion.standard, value: isGone)
        .anchorPreference(key: UnlockFlightAnchors.self, value: .bounds) {
            UnlockFlightAnchors.Value(key: $0)
        }
    }
}

private struct UnlockManageMenu: ViewModifier {
    let isReady: Bool
    let manage: (() -> Void)?

    func body(content: Content) -> some View {
        content.contextMenu {
            if isReady, let manage {
                Button("Change or turn off", action: manage)
            }
        }
    }
}

/// A round floating key with its name under it, and a note when there is more to say.
struct RoundKey<Mark: View>: View {
    enum Look { case plain, quiet, filled }

    let title: String
    var note: String?
    var look: Look = .plain
    var isDisabled = false
    let action: () -> Void
    @ViewBuilder let mark: Mark

    var body: some View {
        Button(action: action) {
            VStack(spacing: Metrics.Spacing.s) {
                mark
                    .foregroundStyle(ink)
                    .opacity(isDisabled ? Metrics.Opacity.dim : 1)
                    .frame(width: Metrics.Settings.roundKey, height: Metrics.Settings.roundKey)
                    .background(look == .filled ? Palette.fg : .clear, in: .circle)
                    .glassEffect(.control.interactive(!isDisabled), in: .circle)
                Text(title).font(.lineStrong)
                    .foregroundStyle(isDisabled || look == .quiet ? Palette.muted : Palette.fg)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                if let note {
                    Text(note).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: Metrics.Settings.roundKeyNote)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(isDisabled)
        .accessibilityLabel(title)
        .accessibilityValue(note ?? "")
    }

    private var ink: Color {
        switch look {
        case .plain: Palette.fg
        case .quiet: Palette.muted
        case .filled: Palette.bg
        }
    }
}

/// What went wrong, in place of the two round keys, with one way on.
struct UnlockTroubleBlock: View {
    let trouble: UnlockTrouble
    let act: () -> Void

    var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            VStack(spacing: Metrics.Spacing.s) {
                Text(trouble.title).font(.settingsFigure).foregroundStyle(Palette.fg)
                    .accessibilityAddTraits(.isHeader)
                Text(trouble.detail).font(.titleLight).foregroundStyle(Palette.muted)
            }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            Button(trouble.button, action: act)
                .buttonStyle(.pill(.filled))
                .accessibilityIdentifier(AID.unlockDone)
        }
    }
}

/// What Unlock's sheet says where there is nothing to do with it here.
struct UnlockSheetLook: View {
    let state: UnlockState
    let close: () -> Void

    var body: some View {
        SetupStage(
            title: title, lead: lead, button: "Done",
            isMain: state == .noBiometry, id: AID.unlockDone, act: close
        ) {
            LaptopPicture(screen: .locked).frame(width: Metrics.Settings.sleepLaptop)
        }
    }

    private var title: String {
        switch state {
        case .atComputerOnly: "Unlock it at the computer"
        case .noBiometry: UnlockTrouble.noBiometry.title
        default: "Unlock from iPhone"
        }
    }

    private var lead: String {
        switch state {
        case .atComputerOnly: "A Windows computer can’t be unlocked from a phone."
        case .noBiometry: UnlockTrouble.noBiometry.detail
        default: "Life couldn’t read this from your computer."
        }
    }
}

/// Under Unlock from iPhone's switch: where it stands, opening its sheet.
struct UnlockSetupRow: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let state = life.unlock.state(settings.value)
        if state != .unknown {
            SettingsRowButton(title: "Unlock", detail: state.summary) { door.open(.computerUnlock) }
        }
    }
}

#if DEBUG
    private struct UnlockSamples: View {
        var body: some View {
            ScrollView {
                VStack(spacing: Metrics.Spacing.xl) {
                    ForEach(
                        [
                            UnlockState.ready(isUntried: true, isOpen: false), .ready(isUntried: false, isOpen: true),
                            .off, .noPassword(again: .wrong), .noBiometry,
                        ], id: \.self
                    ) { state in
                        UnlockRoundKey(state: state) { /* made up */  }
                    }
                    ForEach(UnlockTrouble.allCases, id: \.self) { trouble in
                        UnlockTroubleBlock(trouble: trouble) { /* made up */  }
                    }
                }
                .padding(Metrics.gutter)
            }
            .background(Palette.bg)
        }
    }

    #Preview("Unlock: every state") { UnlockSamples() }
    #Preview("Unlock: every state, dark") { UnlockSamples().preferredColorScheme(.dark) }
    #Preview("Unlock: large text") { UnlockSamples().dynamicTypeSize(.accessibility3) }
#endif
