import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Unlock on the computer's page: filled when Face ID opens the computer now, quiet with what is missing until then.
/// How it looks is here and in `UnlockSheetLook` alone; what a tap does is `UnlockState`'s.
struct UnlockRoundKey: View {
    let state: UnlockState
    let isLocked: Bool
    var isBusy = false
    var isDisabled = false
    let act: (UnlockState.Tap) -> Void

    var body: some View {
        if let tap = state.tap(isLocked: isLocked) {
            RoundKey(
                title: "Unlock", note: note, look: tap == .unlock ? .main : .notReady, isBusy: isBusy,
                isDisabled: isDisabled
            ) {
                act(tap)
            } mark: {
                Glyph(.unlock)
            }
            .accessibilityIdentifier(AID.unlockNow)
        }
    }

    private var note: String? {
        switch state {
        case .off, .sendKey, .otherKey: state.word.map { "\($0). Tap to turn on" }
        case .broken: state.word.map { "\($0). Tap to repair" }
        default: state.word
        }
    }
}

extension UnlockState {
    /// Why this iPhone will never unlock this computer.
    var elsewhere: String? {
        switch self {
        case .atComputerOnly, .noFaceID: word
        default: nil
        }
    }
}

/// A round floating key with its name under it, and what is missing when it isn't ready.
struct RoundKey<Mark: View>: View {
    enum Look { case main, plain, notReady }

    let title: String
    var note: String?
    var look = Look.plain
    var isBusy = false
    var isDisabled = false
    let action: () -> Void
    @ViewBuilder let mark: Mark

    var body: some View {
        Button(action: action) {
            VStack(spacing: Metrics.Spacing.s) {
                Group { if isBusy { Spinner() } else { mark } }
                    .foregroundStyle(look == .main ? Palette.on : look == .notReady ? Palette.muted : Palette.fg)
                    .opacity(isDisabled ? Metrics.Opacity.dim : 1)
                    .frame(width: Metrics.Settings.roundKey, height: Metrics.Settings.roundKey)
                    .glassEffect(
                        (look == .main ? Glass.regular.tint(Palette.fg) : .control).interactive(!isDisabled),
                        in: .circle)
                Text(title).font(.lineStrong)
                    .foregroundStyle(isDisabled || look == .notReady ? Palette.muted : Palette.fg)
                if let note {
                    Text(note).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: note == nil ? nil : Metrics.Settings.roundKeyNote)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(isDisabled || isBusy)
        .accessibilityLabel(title)
        .accessibilityValue(note ?? "")
    }
}

/// What the sheet says and offers in each state.
struct UnlockSheetLook<Switch: View>: View {
    let state: UnlockState
    /// The step opened on the computer from this sheet.
    var hasOpened = false
    var isBusy = false
    var isOutOfReach = false
    var failure: String?
    let setUp: () -> Void
    /// Turning it off, once it works.
    @ViewBuilder let onSwitch: Switch

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            LaptopPicture(screen: .locked).frame(width: Metrics.Settings.sleepLaptop).frame(maxWidth: .infinity)
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text(title).font(.settingsFigure).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
                if let lead { Text(lead).font(.titleLight).foregroundStyle(Palette.muted) }
            }
            .fixedSize(horizontal: false, vertical: true)
            if let code {
                Text(code).speechSpellsOutCharacters().font(.settingsState).monospacedDigit()
                    .foregroundStyle(Palette.fg)
                    .minimumScaleFactor(0.6).accessibleLineLimit()
                    .frame(maxWidth: .infinity)
            }
            SettingsFailure(text: failure ?? (isOutOfReach ? "This phone can’t reach your computer." : nil))
            if let button {
                Button(button, action: setUp)
                    .buttonStyle(.pill(code == nil ? .filled : .quiet, isBusy: isBusy))
                    .disabled(isOutOfReach || isBusy)
                    .frame(maxWidth: .infinity)
                    .accessibilityIdentifier(AID.unlockSetUp)
            }
            if state == .ready { onSwitch }
        }
        .motion(Motion.standard, value: state)
    }

    /// The code to compare, once the computer's prompt shows it.
    private var code: String? {
        switch state {
        case .approveOnComputer(let code): code
        case .broken(let code): hasOpened ? code : nil
        default: nil
        }
    }

    private var title: String {
        if code != nil { return "Finish at your computer" }
        return switch state {
        case .off, .sendKey, .otherKey: "Unlock with Face ID?"
        case .broken: "Unlock needs a fix"
        case .ready: "Unlock is on"
        case .unknown, .atComputerOnly, .noFaceID, .approveOnComputer: "Unlock from iPhone"
        }
    }

    private var lead: String? {
        if code != nil {
            return
                "On your computer, agree to unlocking from your iPhone. Check it shows the same code, then type its password there."
        }
        return switch state {
        case .off, .sendKey: "Face ID on this iPhone opens your locked computer. It asks for its password once."
        case .otherKey: "Your computer trusts another key now. This iPhone’s replaces it, with the computer’s password."
        case .broken: "Part of it is missing on your computer. Repairing it asks for its password once."
        case .ready: "Face ID on this iPhone opens your computer when it is awake and locked."
        case .unknown, .atComputerOnly, .noFaceID, .approveOnComputer: state.word.map { "\($0)." }
        }
    }

    private var button: String? {
        if code != nil { return "Open again on your computer" }
        return switch state {
        case .off, .sendKey, .otherKey: "Turn on"
        case .broken: "Repair"
        case .ready, .unknown, .atComputerOnly, .noFaceID, .approveOnComputer: nil
        }
    }
}

/// Under Unlock from iPhone's switch: what it still waits for, opening its sheet. Nothing while it is off or works.
struct UnlockSetupRow: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let state = UnlockState.now(settings.value)
        if state != .off, state != .unknown, let word = state.word {
            SettingsRowButton(title: "Unlock setup", detail: word, isFlagged: state.tap(isLocked: false) == .setUp) {
                door.open(.computerUnlock)
            }
        }
    }
}

#if DEBUG
    private enum UnlockSample {
        static let states: [(name: String, state: UnlockState)] = [
            ("Off", .off), ("On, no key sent", .sendKey), ("Another key", .otherKey),
            ("Waiting at the computer", .approveOnComputer(code: "4821-77")), ("Broken", .broken(code: nil)),
            ("Ready", .ready), ("No Face ID", .noFaceID), ("Windows", .atComputerOnly), ("Unknown", .unknown),
        ]

        static func keys(_ state: UnlockState) -> some View {
            VStack(spacing: Metrics.Spacing.xxl) {
                ForEach([true, false], id: \.self) { isLocked in
                    ComputerControls(
                        state: ComputerState(power: .awake, isLocked: state == .atComputerOnly ? nil : isLocked),
                        unlock: state, tapUnlock: { _ in /* made up */ }, sleep: { /* made up */  })
                }
            }
            .padding(Metrics.gutter)
            .background(Palette.bg)
        }

        static func setup(_ state: UnlockState, failure: String? = nil) -> some View {
            UnlockSheetLook(
                state: state, failure: failure, setUp: { /* made up */  },
                onSwitch: { SettingsSwitchLine(title: "Unlock from iPhone", isOn: true) { _ in /* made up */ } }
            )
            .padding(Metrics.gutter)
            .background(Palette.sheet)
        }
    }

    #Preview("Key: ready") { UnlockSample.keys(.ready) }
    #Preview("Key: off") { UnlockSample.keys(.off) }
    #Preview("Key: on, no key sent") { UnlockSample.keys(.sendKey) }
    #Preview("Key: another key") { UnlockSample.keys(.otherKey) }
    #Preview("Key: waiting at the computer") { UnlockSample.keys(.approveOnComputer(code: "4821-77")) }
    #Preview("Key: broken") { UnlockSample.keys(.broken(code: nil)) }
    #Preview("Key: no Face ID") { UnlockSample.keys(.noFaceID) }
    #Preview("Key: Windows") { UnlockSample.keys(.atComputerOnly) }
    #Preview("Key: busy") {
        UnlockRoundKey(state: .ready, isLocked: true, isBusy: true) { _ in /* made up */ }
    }
    #Preview("Sheet: off") { UnlockSample.setup(.off) }
    #Preview("Sheet: a step failed") {
        UnlockSample.setup(.sendKey, failure: "Your computer didn’t get this iPhone’s key. Try again.")
    }
    #Preview("Sheet: another key") { UnlockSample.setup(.otherKey) }
    #Preview("Sheet: waiting at the computer") { UnlockSample.setup(.approveOnComputer(code: "4821-77")) }
    #Preview("Sheet: broken") { UnlockSample.setup(.broken(code: nil)) }
    #Preview("Sheet: ready") { UnlockSample.setup(.ready) }
    #Preview("Sheet: no Face ID") { UnlockSample.setup(.noFaceID) }
    #Preview("Unlock: every state, dark") {
        ScrollView {
            ForEach(UnlockSample.states, id: \.name) { sample in
                Text(sample.name).font(.meta).foregroundStyle(Palette.muted)
                UnlockSample.keys(sample.state)
                UnlockSample.setup(sample.state)
            }
        }
        .preferredColorScheme(.dark)
    }
#endif
