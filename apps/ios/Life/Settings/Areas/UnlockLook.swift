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
    let act: () -> Void

    private var isReady: Bool {
        if case .ready = state { true } else { false }
    }

    /// The cream key: a tap unlocks now.
    private var isLive: Bool {
        if case .ready(_, isOpen: false) = state, !isDisabled { true } else { false }
    }

    private var look: RoundKey<AnyView>.Look {
        switch phase {
        case .sending: .quiet
        case .idle, .looking, .unlocked: isLive ? .filled : isReady ? .plain : .quiet
        }
    }

    var body: some View {
        RoundKey(
            title: "Unlock", note: phase == .idle ? state.note : nil, look: look, isDisabled: isDisabled, action: act
        ) {
            AnyView(mark)
        }
        .accessibilityIdentifier(AID.unlockNow)
    }

    @ViewBuilder private var mark: some View {
        if case .sending = phase {
            Spinner(size: .small)
        } else {
            Glyph(phase == .looking ? .faceID : isReady ? .key : .blankKey)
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
                if let note {
                    Text(note).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: note == nil ? nil : Metrics.Settings.roundKeyNote)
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
                Text(trouble.detail).font(.body15).foregroundStyle(Palette.muted)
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
            title: state == .atComputerOnly ? "Unlock it at the computer" : "Unlock from iPhone",
            lead: state == .atComputerOnly
                ? "A Windows computer can’t be unlocked from a phone." : "Life couldn’t read this from your computer.",
            button: "Done", isMain: false, id: AID.unlockDone, act: close
        ) {
            LaptopPicture(screen: .locked).frame(width: Metrics.Settings.sleepLaptop)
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
                            .off, .noPassword(again: .wrong), .noFaceID, .oldUnlockThere,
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
