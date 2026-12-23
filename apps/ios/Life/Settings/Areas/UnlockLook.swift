import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Unlock on the computer's page, always there, with why it unlocks nothing now. A tap opens its sheet.
struct UnlockRoundKey: View {
    let state: UnlockState
    var isDisabled = false
    let act: () -> Void

    var body: some View {
        RoundKey(title: "Unlock", note: state.word, look: .quiet, isDisabled: isDisabled, action: act) {
            Glyph(.unlock)
        }
        .accessibilityIdentifier(AID.unlockNow)
    }
}

/// A round floating key with its name under it, and a note when there is more to say.
struct RoundKey<Mark: View>: View {
    enum Look { case plain, quiet }

    let title: String
    var note: String?
    var look = Look.plain
    var isDisabled = false
    let action: () -> Void
    @ViewBuilder let mark: Mark

    var body: some View {
        Button(action: action) {
            VStack(spacing: Metrics.Spacing.s) {
                mark
                    .foregroundStyle(look == .quiet ? Palette.muted : Palette.fg)
                    .opacity(isDisabled ? Metrics.Opacity.dim : 1)
                    .frame(width: Metrics.Settings.roundKey, height: Metrics.Settings.roundKey)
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
}

/// What Unlock's sheet says in each state.
struct UnlockSheetLook: View {
    let state: UnlockState
    let close: () -> Void

    var body: some View {
        SetupStage(title: title, lead: lead, button: "Done", isMain: false, id: AID.unlockDone, act: close) {
            LaptopPicture(screen: .locked).frame(width: Metrics.Settings.sleepLaptop)
        }
        .motion(Motion.standard, value: state)
    }

    private var title: String {
        switch state {
        case .unknown: "Unlock from iPhone"
        case .atComputerOnly: "Unlock it at the computer"
        case .paused: "Unlock is paused"
        }
    }

    private var lead: String {
        switch state {
        case .unknown: "Life couldn’t read this from your computer."
        case .atComputerOnly: "A Windows computer can’t be unlocked from a phone."
        case .paused(_, isOnComputer: true):
            "Life is making it safer. It is still on your computer: remove it in Computer, Connection and setup, Computer setup."
        case .paused: "Life is making it safer."
        }
    }
}

/// Under Unlock from iPhone's switch: that it is paused, opening its sheet.
struct UnlockSetupRow: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let state = UnlockState.of(settings.value)
        if state != .unknown {
            SettingsRowButton(title: "Unlock", detail: state.word) { door.open(.computerUnlock) }
        }
    }
}

#if DEBUG
    private struct UnlockSamples: View {
        var body: some View {
            ScrollView {
                ForEach(
                    [
                        UnlockState.paused(isOn: true, isOnComputer: true), .paused(isOn: false, isOnComputer: false),
                        .atComputerOnly, .unknown,
                    ], id: \.self
                ) { state in
                    UnlockRoundKey(state: state) { /* made up */  }
                    UnlockSheetLook(state: state) { /* made up */  }.padding(Metrics.gutter)
                }
            }
            .background(Palette.sheet)
        }
    }

    #Preview("Unlock: every state") { UnlockSamples() }
    #Preview("Unlock: every state, dark") { UnlockSamples().preferredColorScheme(.dark) }
    #Preview("Unlock: large text") { UnlockSamples().dynamicTypeSize(.accessibility3) }
#endif
