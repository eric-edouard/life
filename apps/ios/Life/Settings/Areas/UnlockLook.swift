import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Unlock on the computer's page, always there: it fills as setup advances, and says under it why it isn't full.
/// How it looks is here and in `UnlockSheetLook` alone; what a tap does is `UnlockState`'s.
struct UnlockRoundKey: View {
    let state: UnlockState
    let isLocked: Bool
    var isBusy = false
    var isDisabled = false
    let act: (UnlockState.Tap) -> Void

    var body: some View {
        RoundKey(
            title: "Unlock", note: state.note(isLocked: isLocked), filled: state.progress(isLocked: isLocked),
            isFlagged: state.isUnfinished, isFaint: state.isImpossible, isBusy: isBusy, isDisabled: isDisabled
        ) {
            act(state.tap(isLocked: isLocked))
        } mark: {
            Glyph(.unlock)
        }
        .accessibilityIdentifier(AID.unlockNow)
    }
}

/// A round floating key with its name under it, filled from the bottom as far as it is ready, and a note when there is
/// more to say.
struct RoundKey<Mark: View>: View {
    let title: String
    var note: String?
    /// 0 to 1.
    var filled = 0.0
    var isFlagged = false
    /// Nothing a tap here can change; it still says why.
    var isFaint = false
    var isBusy = false
    var isDisabled = false
    let action: () -> Void
    @ViewBuilder let mark: Mark
    @ScaledMetric(relativeTo: .footnote) private var column = Metrics.Settings.roundKeyNote

    var body: some View {
        Button(action: action) {
            VStack(spacing: Metrics.Spacing.s) {
                face.foregroundStyle(Palette.fg)
                    .overlay {
                        // The same mark in the filling's own ink, so it reads at every level.
                        face.foregroundStyle(Palette.on).background(Palette.fg)
                            .mask { FillLevel(level: filled) }
                            .accessibilityHidden(true)
                    }
                    .clipShape(.circle)
                    .opacity(isDisabled || isFaint ? Metrics.Opacity.dim : 1)
                    .glassEffect(.control.interactive(!isDisabled), in: .circle)
                Text(title).font(.lineStrong)
                    .foregroundStyle(isDisabled || isFaint ? Palette.muted : Palette.fg)
                if let note {
                    Text(note).font(.line).foregroundStyle(isFlagged ? Palette.flag : Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .multilineTextAlignment(.center)
            .frame(width: min(column, Metrics.Settings.roundKeyNote * 1.6))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .motion(Motion.fills, value: filled)
        .disabled(isDisabled || isBusy)
        .accessibilityLabel(title)
        .accessibilityValue(note ?? "")
    }

    private var face: some View {
        Group { if isBusy { Spinner() } else { mark } }
            .frame(width: Metrics.Settings.roundKey, height: Metrics.Settings.roundKey)
    }
}

/// The part of a key filled so far, from the bottom.
nonisolated private struct FillLevel: Shape {
    var level: Double

    var animatableData: Double {
        get { level }
        set { level = newValue }
    }

    func path(in rect: CGRect) -> Path {
        let height: CGFloat = rect.height * CGFloat(level)
        return Path(CGRect(x: rect.minX, y: rect.maxY - height, width: rect.width, height: height))
    }
}

/// What the sheet says and offers while no window waits at the computer (`FinishAtComputer` takes over then).
struct UnlockSheetLook: View {
    enum Act { case setUp, unlock, close }

    let state: UnlockState
    var isLocked = true
    var isBusy = false
    var isOutOfReach = false
    /// Why his last tap stopped.
    var failure: String?
    let act: (Act) -> Void

    var body: some View {
        let tap = button
        let lines = state.setupLines(failure: failure)
        SetupStage(
            title: title, lead: lead, lines: lines,
            failure: isOutOfReach ? "This phone can’t reach your computer." : lines.isEmpty ? failure : nil,
            button: tap.words, isMain: tap.act != .close, isBusy: isBusy,
            isDisabled: isOutOfReach && tap.act != .close, id: AID.unlockSetUp, act: { act(tap.act) },
            picture: { UnlockScene(state: state, isBusy: isBusy, hasFailed: failure != nil) }
        )
        .motion(Motion.standard, value: state)
    }

    private var title: String {
        if failure != nil, !state.steps.isEmpty { return "Setup didn’t finish" }
        return switch state {
        case .off: "Unlock with Face ID"
        case .sendKey, .broken: isBusy ? "Unlock with Face ID" : "Setup didn’t finish"
        case .otherKey: "Set up again"
        case .ready: "Unlock is ready"
        case .noFaceID: "Needs Face ID"
        case .atComputerOnly: "Unlock it at the computer"
        case .paused: "Unlock is paused"
        case .unknown, .approveOnComputer: "Unlock from iPhone"
        }
    }

    private var lead: String {
        switch state {
        case .off: "Open your locked computer from this iPhone."
        case .sendKey: isBusy ? "Open your locked computer from this iPhone." : "Nothing changed on your computer."
        case .broken: "Part of it is missing on your computer. Its password still works."
        case .otherKey: "Your computer has the key of another iPhone. Setting up again replaces it."
        case .ready:
            isLocked
                ? "Life never sees your computer’s password." : "It works the next time your computer is locked."
        case .noFaceID: "This iPhone has no Face ID, so it can’t hold the key. Unlock at your computer instead."
        case .atComputerOnly: "A Windows computer can’t be unlocked from a phone."
        case .paused(_, isOnComputer: true):
            "Life is making it safer. It is still on your computer: remove it in Settings, Computer, Computer setup."
        case .paused: "Life is making it safer."
        case .unknown, .approveOnComputer: "Life couldn’t read this from your computer."
        }
    }

    private var button: (words: String, act: Act) {
        if isBusy { return (state == .ready ? "Unlocking" : "Getting ready", .setUp) }
        if failure != nil, !state.steps.isEmpty { return ("Try again", .setUp) }
        return switch state {
        case .off: ("Turn on", .setUp)
        case .sendKey, .broken: ("Finish setup", .setUp)
        case .otherKey: ("Set up again", .setUp)
        case .ready where isLocked: ("Unlock now", .unlock)
        case .ready, .noFaceID, .atComputerOnly, .unknown, .approveOnComputer, .paused: ("Done", .close)
        }
    }
}

/// Once it works, or waits at the computer: its switch, and starting over with a new key.
struct UnlockKeep<Switch: View>: View {
    let isBusy: Bool
    let isOutOfReach: Bool
    let setUpAgain: () -> Void
    @ViewBuilder let onSwitch: Switch

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            onSwitch
            Text("If Face ID changed on this iPhone, set it up again.").font(.line).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            Button("Set up again", action: setUpAgain)
                .buttonStyle(.pill(.quiet, isBusy: isBusy))
                .disabled(isOutOfReach || isBusy)
                .accessibilityIdentifier(AID.unlockSetUpAgain)
        }
        .padding(.top, Metrics.Spacing.l)
    }
}

/// This iPhone's Face ID, its key, and the locked computer: the key is as far as setup really is.
struct UnlockScene: View {
    let state: UnlockState
    var isBusy = false
    var hasFailed = false

    private static let box = Metrics.Settings.unlockScene
    /// Where the phone and the computer stand in it.
    private static let phone = CGRect(x: 8, y: 2, width: 74, height: 146)
    private static let laptop = CGPoint(x: 147, y: 12)
    private static let laptopWidth: CGFloat = 190

    var body: some View {
        GeometryReader { space in
            let scale: CGFloat = space.size.width / Self.box.width
            ZStack(alignment: .topLeading) {
                HandsetFace(tint: isReady ? Palette.ok : state == .noFaceID ? Palette.faint : Palette.fg)
                    .frame(width: Self.phone.width, height: Self.phone.height)
                    .offset(x: Self.phone.minX, y: Self.phone.minY)
                computer.frame(width: Self.laptopWidth).offset(x: Self.laptop.x, y: Self.laptop.y)
                Image(systemName: "key.fill").font(.settingsFigure).rotationEffect(.degrees(-90))
                    .foregroundStyle(hasFailed ? Palette.flag : Palette.fg)
                    .opacity(isReady || state.isImpossible || state == .unknown ? 0 : 1)
                    .position(x: 106 + 22 * way, y: 75)
            }
            .frame(width: Self.box.width, height: Self.box.height, alignment: .topLeading)
            .scaleEffect(scale, anchor: .topLeading)
        }
        .aspectRatio(Self.box, contentMode: .fit)
        .frame(maxWidth: Self.box.width)
        .dynamicTypeSize(.large)
        .motion(Motion.fills, value: way)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isReady ? "Your iPhone unlocks your computer" : "Your iPhone and your computer")
    }

    private var isReady: Bool { state == .ready }

    /// Half way between them while the key is made and sent, or stopped there.
    private var way: CGFloat { isBusy || hasFailed || state.isUnfinished ? 0.5 : 0 }

    private var computer: some View {
        LaptopPicture(screen: .dark).overlay {
            GeometryReader { space in
                let scale: CGFloat = space.size.width / LaptopPicture.box.width
                let glass = LaptopPicture.glass
                Palette.paper.overlay {
                    Glyph(isReady ? .unlock : .lock, size: glass.height * scale * 0.5)
                        .foregroundStyle(isReady ? Palette.ok : Palette.fg)
                }
                .frame(width: glass.width * scale, height: glass.height * scale)
                .clipShape(.rect(cornerRadius: LaptopPicture.glassRadius * scale, style: .continuous))
                .offset(x: glass.minX * scale, y: glass.minY * scale)
            }
        }
    }
}

/// The phone with Face ID on its screen.
private struct HandsetFace: View {
    let tint: Color

    var body: some View {
        RoundedRectangle(cornerRadius: Metrics.Radius.block, style: .continuous).fill(Palette.frame)
            .overlay {
                RoundedRectangle(cornerRadius: Metrics.Radius.block - Metrics.Spacing.xs, style: .continuous)
                    .fill(Palette.paper).padding(Metrics.Spacing.xs)
            }
            .overlay {
                Image(systemName: "faceid").font(.settingsTitle).foregroundStyle(tint).accessibilityHidden(true)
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
            SettingsRowButton(title: "Unlock setup", detail: word, isFlagged: !state.steps.isEmpty) {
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
            ("Ready", .ready), ("Paused", .paused(isOn: true, isOnComputer: true)), ("No Face ID", .noFaceID),
            ("Windows", .atComputerOnly), ("Unknown", .unknown),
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

        static func setup(
            _ state: UnlockState, isLocked: Bool = true, isBusy: Bool = false, failure: String? = nil
        ) -> some View {
            VStack {
                UnlockSheetLook(state: state, isLocked: isLocked, isBusy: isBusy, failure: failure) {
                    _ in /* made up */
                }
                if state.offersSetUpAgain {
                    UnlockKeep(isBusy: false, isOutOfReach: false, setUpAgain: { /* made up */  }) {
                        SettingsSwitchLine(title: "Unlock from iPhone", isOn: true) { _ in /* made up */ }
                    }
                }
            }
            .padding(Metrics.gutter)
            .background(Palette.raised)
        }
    }

    /// Setup advancing, to see the key fill.
    private struct FillingSample: View {
        @State private var at = 0
        private let states: [UnlockState] = [.off, .sendKey, .approveOnComputer(code: "4821-77"), .ready]

        var body: some View {
            Button("Next") { at = (at + 1) % states.count }.buttonStyle(.pill(.quiet))
            UnlockRoundKey(state: states[at], isLocked: true) { _ in /* made up */ }
        }
    }

    #Preview("Key: filling up") { FillingSample() }
    #Preview("Key: every state") {
        ScrollView {
            ForEach(UnlockSample.states, id: \.name) { sample in
                Text(sample.name).font(.meta).foregroundStyle(Palette.muted)
                UnlockSample.keys(sample.state)
            }
        }
    }
    #Preview("Key: busy") {
        UnlockRoundKey(state: .ready, isLocked: true, isBusy: true) { _ in /* made up */ }
    }
    #Preview("Sheet: off") { UnlockSample.setup(.off) }
    #Preview("Sheet: getting ready") { UnlockSample.setup(.sendKey, isBusy: true) }
    #Preview("Sheet: a step failed") {
        UnlockSample.setup(.sendKey, failure: "This iPhone’s key couldn’t be set up. Try again.")
    }
    #Preview("Sheet: on, no key sent") { UnlockSample.setup(.sendKey) }
    #Preview("Sheet: another key") { UnlockSample.setup(.otherKey) }
    #Preview("Sheet: broken") { UnlockSample.setup(.broken(code: nil)) }
    #Preview("Sheet: ready, locked") { UnlockSample.setup(.ready) }
    #Preview("Sheet: ready, unlocked") { UnlockSample.setup(.ready, isLocked: false) }
    #Preview("Sheet: no Face ID") { UnlockSample.setup(.noFaceID) }
    #Preview("Sheet: Windows") { UnlockSample.setup(.atComputerOnly) }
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
