import LifeSettingsMeta
import Glance
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// The laptop on Settings > Computer with his computer's real screen in it: a small still on arrival, then about every
/// 5 s, only while this page is in front (`isWatching`). A tap opens See my computer, or turns on what is missing.
struct ComputerStill: View {
    let state: ComputerState
    var isOutOfReach = false
    var lock = LockFace()
    /// An unlock is on screen: the drawn lock stands in for whatever the screen read says.
    var isUnlocking = false
    /// Drawn beside the stacked round keys: fills its column without extra side margin.
    var isBesideKeys = false
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isTopLayer) private var isTopLayer
    @Environment(LifeStore.self) private var life: LifeStore?
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var stills = ComputerStills()
    @State private var isBusy = false
    @State private var failure: String?

    /// What starts the asking over: coming in front, and a lock or an unlock, whose picture is another.
    private struct Watch: Equatable {
        let isWatching: Bool
        let isLocked: Bool?
    }

    @ViewBuilder var phonePicture: some View {
        let known = self.known
        VStack(spacing: Metrics.Spacing.s) {
            ComputerStillLook(
                shown: isUnlocking ? .locked : stills.shown(known), picture: stills.picture, before: stills.before,
                isOutOfReach: isOutOfReach, isWaiting: step?.status == .waiting, isBusy: isBusy, lock: lock,
                isBesideKeys: isBesideKeys, shape: settings?.value?.hostComputer?.computerShape ?? .laptop
            ) { act in
                switch act {
                case .see: door?.open(.computer(.screen()), zoom: .system)
                case .turnOn: run { await life?.turnOnScreenOnPhone() }
                case .finishSetup: finishSetup()
                }
            }
            SettingsFailure(text: failure).multilineTextAlignment(.center)
        }
        .task(id: Watch(isWatching: isWatching(known), isLocked: state.isLocked)) {
            if isWatching(known), let life { await stills.watch(life.api) }
        }
        .onChange(of: scenePhase) { _, phase in if phase == .background { stills.forget() } }
        .onChange(of: known, initial: true) { _, known in stills.learn(known) }
        // The still knows of a lock, an unlock or a link that is back before the page does.
        .onChange(of: isSeenLocked) { _, isLocked in
            if let isLocked, isLocked != state.isLocked { refreshSettings() }
        }
        .onChange(of: stills.seenAt) { _, seenAt in
            if seenAt != nil, isOutOfReach { refreshSettings() }
        }
        // Turned off or no longer allowed, elsewhere: until the page knows, it offers the wrong way back.
        .onChange(of: stills.why) { _, why in
            if why == .off || why == .permission { refreshSettings() }
        }
    }

    private var known: ComputerStills.Known {
        let view = settings?.value
        let isAwake: Bool? =
            switch state.power {
            case .awake: true
            case .asleep: false
            case .unknown: nil
            }
        return ComputerStills.Known(
            isAwake: isAwake, isLocked: state.isLocked, isOutOfReach: isOutOfReach,
            isOn: view?.setting(SettingsMap.screenOnPhone).flatMap { $0.isUnavailable ? nil : $0.value.isOn },
            givesStills: view?.hostScreen?.givesStills ?? (view?.hostUnlock != nil))
    }

    private func isWatching(_ known: ComputerStills.Known) -> Bool {
        known.mayShow && (state.power == .awake || isOutOfReach) && scenePhase == .active && isTopLayer
            && door?.isUncovered(.area(.computer)) == true
    }

    private var isSeenLocked: Bool? {
        stills.why == .locked ? true : stills.picture != nil && !stills.isOld ? false : nil
    }

    private var step: MacStep? { settings?.value?.macStep(Self.step) }
    private static let step = "computer_screen"

    /// "Not allowed yet": only the computer can.
    private func finishSetup() { door?.open(.settings(.finishAtComputer(.screen)), zoom: .system) }

    private func refreshSettings() {
        Task { await life?.refreshSettings() }
    }

    private func run(_ act: @escaping @MainActor () async -> String?) {
        (isBusy, failure) = (true, nil)
        Task {
            failure = await act()
            isBusy = false
        }
    }
}

/// How the laptop looks in each state, its line under it, and what a tap does.
struct ComputerStillLook: View {
    enum Act { case see, turnOn, finishSetup }

    let shown: ComputerStills.Shown
    var picture: Data?
    var before: Data?
    var isOutOfReach = false
    /// Its step is open on the computer.
    var isWaiting = false
    var isBusy = false
    var lock = LockFace()
    var isBesideKeys = false
    var shape = ComputerShape.laptop
    let act: (Act) -> Void
    @Environment(\.lifeReach) private var reach

    var body: some View {
        let tap = self.tap
        Button {
            if let tap { act(tap) }
        } label: {
            VStack(spacing: Metrics.Spacing.m) {
                LaptopPicture(
                    screen: screen,
                    lock: lock,
                    shape: shape,
                    isShutLid: shape == .laptop && shown == .asleep,
                    isDimmed: shape != .laptop && shown == .asleep
                )
                .overlay { onGlass }
                .anchorPreference(key: UnlockFlightAnchors.self, value: .bounds) {
                    UnlockFlightAnchors.Value(laptop: $0)
                }
                .padding(.horizontal, isBesideKeys ? Metrics.Spacing.zero : Metrics.Settings.computerSide)
                .frame(maxWidth: Metrics.Settings.computer)
                if let caption {
                    SettingsNoteLine(text: caption)
                }
            }
            .contentShape(.rect)
            .motion(Motion.standard, value: shown)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .allowsHitTesting(tap != nil && !isBusy)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue(caption ?? "")
        .accessibilityAddTraits(tap == nil ? .isImage : .isButton)
        .accessibilityRemoveTraits(tap == nil ? .isButton : [])
        .accessibilityIdentifier(tap == .turnOn ? AID.computerScreenTurnOn : AID.computerScreenRow)
    }

    private var tap: Act? {
        switch shown {
        case .live, .first, .drawn, .displayOff: .see
        case .off: .turnOn
        case .notAllowed: .finishSetup
        // Only the picture fails: See my computer may still open.
        case .lost: isOutOfReach ? nil : .see
        case .locked, .asleep, .unknown: nil
        }
    }

    private var screen: LaptopPicture.Screen {
        switch shown {
        case .asleep, .displayOff: .dark
        case .locked: .locked
        case .drawn: .life
        case .live, .first, .lost, .off, .notAllowed, .unknown: .blank
        }
    }

    private var caption: String? {
        switch shown {
        case .live, .drawn: "Tap to use it from here"
        case .first: "Getting its screen"
        case .lost(let lastSeen?):
            "Last seen at \(lastSeen.formatted(date: .omitted, time: .shortened)). Trying again."
        case .lost:
            isOutOfReach
                ? (reach == .unknownPhone
                    ? "Your computer doesn’t know this \(DestinationCopy.phone) right now."
                    : "This phone can’t reach your computer.")
                : "Can’t get its screen. Trying again."
        case .asleep: "Wake it at the computer."
        case .displayOff:
            shape == .mini(hasScreen: false) ? "No screen connected" : "Its display is off"
        case .off: "Tap to see it, and tap and type from here"
        case .notAllowed: isWaiting ? "Waiting for your computer" : "Your computer hasn’t allowed it yet"
        case .locked, .unknown: nil
        }
    }

    /// The tappable ones say what the tap opens, by its one name.
    private var label: String {
        switch shown {
        case .live, .first, .drawn, .displayOff: "See my computer"
        case .off: "See its screen"
        case .notAllowed: "Finish setup to see its screen"
        case .lost where !isOutOfReach: "See my computer"
        case .lost: picture == nil ? "Your computer" : "Your computer’s last picture"
        case .locked: "Your computer, locked"
        case .asleep: "Your computer, asleep"
        case .unknown: "Your computer"
        }
    }

    /// What is on the laptop's own screen.
    private var onGlass: some View {
        GeometryReader { space in
            if let glass = LaptopPicture.glass(for: shape) {
                let scale: CGFloat = space.size.width / LaptopPicture.box.width
                inGlass
                    .frame(width: glass.width * scale, height: glass.height * scale)
                    .clipShape(.rect(cornerRadius: LaptopPicture.glassRadius * scale, style: .continuous))
                    .offset(x: glass.minX * scale, y: glass.minY * scale)
            }
        }
    }

    @ViewBuilder private var inGlass: some View {
        switch shown {
        case .live, .lost: still
        case .first: Spinner(size: .workPage).foregroundStyle(Palette.fg)
        case .off: key("See its screen")
        case .notAllowed: key("Finish setup")
        case .drawn, .locked, .asleep, .displayOff, .unknown: Color.clear
        }
    }

    @ViewBuilder private var still: some View {
        if let picture {
            ZStack {
                // The new one fades in over the last, never through a dark frame.
                if let before { Self.image(before) }
                Self.image(picture).id(picture).transition(.asymmetric(insertion: .opacity, removal: .identity))
            }
            .opacity(shown == .live ? 1 : 0.4)
            .background(Color.black)
            .motion(Motion.standard, value: picture)
        }
    }

    /// Whole, on black, whatever the display's shape.
    private static func image(_ jpeg: Data) -> some View {
        Color.black.overlay {
            if let image = UIImage(data: jpeg) {
                Image(uiImage: image).resizable().scaledToFit().accessibilityHidden(true)
            }
        }
    }

    /// Drawn on the screen: the whole laptop is the button.
    private func key(_ title: String) -> some View {
        Group {
            if isBusy { Spinner(size: .small, track: Palette.on.opacity(Metrics.Opacity.dim)) } else { Text(title) }
        }
        .font(.lineStrong).foregroundStyle(Palette.on)
        .multilineTextAlignment(.center).minimumScaleFactor(0.6)
        .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.s)
        .background(Palette.fg, in: .capsule)
        .padding(.horizontal, Metrics.Spacing.s)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }
}

#if DEBUG
    /// The laptop in every state, over a made-up screen.
    private struct ComputerStillSamples: View {
        private static let states: [(name: String, shown: ComputerStills.Shown)] = [
            ("Live", .live), ("First moment", .first), ("Link dropped", .lost(lastSeen: .now)),
            ("Link dropped, nothing seen", .lost(lastSeen: nil)), ("Locked", .locked), ("Asleep", .asleep),
            ("Display off", .displayOff), ("Not turned on", .off), ("Not allowed yet", .notAllowed),
            ("Windows", .drawn), ("Unknown", .unknown),
        ]

        private static let screen: Data = {
            let size = CGSize(width: 320, height: 200)
            return UIGraphicsImageRenderer(size: size).jpegData(withCompressionQuality: 0.8) { context in
                for (color, rect) in [
                    (Palette.ai, CGRect(origin: .zero, size: size)),
                    (Palette.paper, CGRect(x: 20, y: 24, width: 170, height: 130)),
                    (Palette.fg, CGRect(x: 170, y: 60, width: 130, height: 110)),
                ] {
                    UIColor(color).setFill()
                    context.fill(rect)
                }
            }
        }()

        var body: some View {
            ScrollView {
                VStack(spacing: Metrics.Spacing.xl) {
                    ForEach(Self.states, id: \.name) { sample in
                        Text(sample.name).font(.meta).foregroundStyle(Palette.muted)
                        ComputerStillLook(
                            shown: sample.shown, picture: sample.name.contains("nothing") ? nil : Self.screen,
                            isOutOfReach: sample.name.contains("nothing")
                        ) { _ in /* made up */ }
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(Metrics.gutter)
            }
            .background(Palette.bg)
        }
    }

    #Preview("Laptop: every state") { ComputerStillSamples() }
    #Preview("Laptop: every state, dark") { ComputerStillSamples().preferredColorScheme(.dark) }
    #Preview("Laptop: largest text") { ComputerStillSamples().dynamicTypeSize(.accessibility5) }
#endif
