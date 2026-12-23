import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// The laptop on Settings > Computer with his computer's real screen in it: a small still on arrival, then about every
/// 5 s, only while this page is in front (`isWatching`); drawn whenever there is none. A tap opens See my computer.
struct ComputerStill: View {
    let state: ComputerState
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isTopLayer) private var isTopLayer
    @Environment(LifeStore.self) private var life: LifeStore?
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var stills = ComputerStills()
    @State private var isTurningOn = false
    @State private var failure: String?

    /// What starts the asking over: coming in front, and a lock or an unlock, whose picture is another.
    private struct Watch: Equatable {
        let isWatching: Bool
        let isLocked: Bool?
    }

    var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            Button {
                door?.open(.computerScreen)
            } label: {
                LaptopPicture(screen: screen).overlay { still }.motion(Motion.standard, value: stills.picture == nil)
            }
            .buttonStyle(.plain)
            .allowsHitTesting(state.power == .awake)
            // "See my computer" just below says and does the same.
            .accessibilityHidden(true)
            .frame(maxWidth: Metrics.Settings.computer)
            if state.power == .awake { offer }
        }
        .task(id: Watch(isWatching: isWatching, isLocked: state.isLocked)) {
            if isWatching, let life { await stills.watch(life.api) }
        }
        .onChange(of: scenePhase) { _, phase in if phase == .background { stills.forget() } }
        // Turned off, asleep or out of reach: what it showed never comes back as if it were new.
        .onChange(of: isOn == true && state.power == .awake) { _, isShowable in
            if !isShowable { stills.forget() }
        }
        // The still knows of a lock or an unlock before the page does.
        .onChange(of: isSeenLocked) { _, isLocked in
            if let isLocked, isLocked != state.isLocked { Task { await life?.refreshSettings() } }
        }
    }

    /// Nil on a Windows computer, which gives no stills, and until Life said.
    private var isOn: Bool? {
        guard let view = settings?.value, view.hostUnlock != nil else { return nil }
        return view.setting(SettingsMap.screenOnPhone).flatMap { $0.isUnavailable ? nil : $0.value.isOn }
    }

    private var isWatching: Bool {
        isOn == true && state.power == .awake && scenePhase == .active && isTopLayer
            && door?.isUncovered(.area(.computer)) == true
    }

    private var isSeenLocked: Bool? {
        stills.why == .locked ? true : stills.picture != nil && !stills.isOld ? false : nil
    }

    private var screen: LaptopPicture.Screen {
        guard state.screen == .life else { return state.screen }
        return switch stills.why {
        case .locked: .locked
        case .noDisplay: .dark
        default: .life
        }
    }

    @ViewBuilder private var still: some View {
        if isOn == true, screen == .life, let picture = stills.picture {
            GeometryReader { space in
                let scale = space.size.width / LaptopPicture.box.width
                let glass = LaptopPicture.glass
                ZStack {
                    // The new one fades in over the last, never through a dark frame.
                    if let before = stills.before { Self.image(before) }
                    Self.image(picture).id(picture)
                        .transition(.asymmetric(insertion: .opacity, removal: .identity))
                }
                .frame(width: glass.width * scale, height: glass.height * scale)
                .opacity(stills.isOld ? 0.4 : 1)
                .background(Color.black)
                .clipShape(.rect(cornerRadius: LaptopPicture.glassRadius * scale, style: .continuous))
                .offset(x: glass.minX * scale, y: glass.minY * scale)
                .motion(Motion.standard, value: picture)
                .motion(Motion.standard, value: stills.isOld)
            }
            // Gone at once when it is locked.
            .transition(.asymmetric(insertion: .opacity, removal: .identity))
        }
    }

    /// Whole, on black, whatever the display's shape.
    private static func image(_ jpeg: Data) -> some View {
        Color.black.overlay {
            if let image = UIImage(data: jpeg) { Image(uiImage: image).resizable().scaledToFit() }
        }
    }

    /// Why the real screen isn't there, when one tap can change it.
    @ViewBuilder private var offer: some View {
        if isOn == false {
            VStack(spacing: Metrics.Spacing.s) {
                Text("See its screen here, and tap and type on it.").font(.line).foregroundStyle(Palette.muted)
                Button("Turn it on", action: turnOn)
                    .buttonStyle(.pill(.quiet, size: .compact, isBusy: isTurningOn))
                    .accessibilityIdentifier(AID.computerScreenTurnOn)
                SettingsFailure(text: failure)
            }
            .multilineTextAlignment(.center)
        } else if isOn == true, stills.why == .permission, let step = settings?.value?.macStep("computer_screen") {
            VStack(spacing: Metrics.Spacing.s) {
                Text("Life isn’t allowed to see its screen yet.").font(.line).foregroundStyle(Palette.muted)
                ComputerStepButton(
                    step: step.id, title: "Set up on your computer", isWaiting: step.status == .waiting, kind: .quiet)
            }
            .multilineTextAlignment(.center)
        }
    }

    private func turnOn() {
        (isTurningOn, failure) = (true, nil)
        Task {
            failure = await life?.turnOnScreenOnPhone()
            isTurningOn = false
        }
    }
}
