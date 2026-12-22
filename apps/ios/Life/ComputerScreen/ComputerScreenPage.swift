import LifeTransport
import LifeUI
import LifeWire
import SwiftUI
import UIKit

/// His computer on his phone, over everything (a cover, `OutsideThread.computerScreen`): its screen as it is now, his
/// fingers as its mouse and the keyboard as its own. Leaving, by Close or with the app, ends the view on the computer.
struct ComputerScreenPage: View {
    let close: () -> Void
    @State private var view: ComputerScreenView
    @State private var picture = ComputerScreenPicture()
    @State private var hands: ComputerScreenHands
    @Environment(\.scenePhase) private var scenePhase

    init(api: any LifeAPI, close: @escaping () -> Void) {
        self.close = close
        let view = ComputerScreenView(api: api)
        _view = State(initialValue: view)
        _hands = State(initialValue: ComputerScreenHands(view: view))
    }

    var body: some View {
        ZStack {
            Palette.bg.ignoresSafeArea()
            if view.phase == .live, let screen = view.screen {
                ComputerScreenSurface(picture: picture, hands: hands, screen: screen)
                    .ignoresSafeArea(edges: hands.isTyping ? [.top, .horizontal] : .all)
                    .transition(.opacity)
            } else {
                ComputerScreenNotice(phase: view.phase) { view.open() }
                    .transition(.opacity)
            }
        }
        .motion(Motion.standard, value: view.phase)
        .safeAreaBar(edge: .top) { top }
        .safeAreaBar(edge: .bottom) {
            if view.phase == .live, let screen = view.screen {
                ComputerScreenKeys(view: view, hands: hands, screen: screen)
            }
        }
        .task {
            view.draw = { picture.draw($0) }
            view.open()
        }
        .onChange(of: view.phase) { _, phase in
            // A screen he only watches is still in use.
            UIApplication.shared.isIdleTimerDisabled = phase == .live
            if phase != .live { hands.isTyping = false }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { leave() }
        }
        .onDisappear {
            UIApplication.shared.isIdleTimerDisabled = false
            leave()
        }
    }

    private var top: some View {
        HStack {
            Spacer()
            ComputerScreenKey(label: GlanceCopy.close, action: close) { Glyph(.close, size: Metrics.CompactTab.icon) }
                .accessibilityIdentifier(AID.computerScreenClose)
        }
        .padding(.horizontal, Metrics.Spacing.l)
    }

    /// Tells the computer, given the few seconds iOS leaves an app that goes.
    private func leave() {
        guard view.phase == .live || view.phase == .connecting else { return }
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "computer screen end") { awake.end() }
        Task {
            await view.close()
            awake.end()
        }
    }
}
