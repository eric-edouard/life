import LifeUI
import SwiftUI
import UIKit
import LifeSettingsMeta

enum MacTitlebarZoom {
    static let stripHeight: CGFloat = 52

    static func performDoubleClickAction() {
        let preference = UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick")?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        let selectorName: String
        switch preference {
        case "minimize": selectorName = "performMiniaturize:"
        case "none": return
        default: selectorName = "performZoom:"
        }
        guard let appClass = NSClassFromString("NSApplication") as? NSObject.Type else { return }
        let sharedSelector = NSSelectorFromString("sharedApplication")
        guard appClass.responds(to: sharedSelector),
            let app = appClass.perform(sharedSelector)?.takeUnretainedValue() as? NSObject
        else { return }
        let keyWindowSelector = NSSelectorFromString("keyWindow")
        guard app.responds(to: keyWindowSelector),
            let nsWindow = app.perform(keyWindowSelector)?.takeUnretainedValue() as? NSObject
        else { return }
        let actionSelector = NSSelectorFromString(selectorName)
        guard nsWindow.responds(to: actionSelector) else { return }
        nsWindow.perform(actionSelector, with: nil)
    }
}

struct WindowLimits: UIViewRepresentable {
    let onFullScreen: (Bool) -> Void

    final class Probe: UIView {
        var onFullScreen: (Bool) -> Void
        private var lastFullScreen: Bool?

        init(onFullScreen: @escaping (Bool) -> Void) {
            self.onFullScreen = onFullScreen
            super.init(frame: .zero)
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            configure()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            reportFullScreen()
        }

        private func configure() {
            guard let scene = window?.windowScene else { return }
            window?.tintColor = UIColor(Palette.fg)
            scene.titlebar?.titleVisibility = .hidden
            scene.titlebar?.toolbar = nil
            scene.sizeRestrictions?.minimumSize = CGSize(
                width: MacColumnLayout.windowMinWidth, height: MacColumnLayout.windowMinHeight)
            reportFullScreen()
        }

        private func reportFullScreen() {
            let full = window?.windowScene?.isFullScreen ?? false
            guard full != lastFullScreen else { return }
            lastFullScreen = full
            let callback = onFullScreen
            Task { @MainActor in callback(full) }
        }
    }

    func makeUIView(context: Context) -> Probe { Probe(onFullScreen: onFullScreen) }
    func updateUIView(_ uiView: Probe, context: Context) { uiView.onFullScreen = onFullScreen }
}

extension View {
    @ViewBuilder func presentedPage(_ route: OutsideThread, close: @escaping () -> Void) -> some View {
        Group {
            switch route {
            case .computer(.unlock), .computer(.screen), .pendant(.pair), .pendant(.replace), .mediaPicker(.camera):
                PhoneOnlyPage(message: "Open Life on your phone to do this.", close: close)
            default: self
            }
        }
        .background {
            if case .computer(.browserTurn) = route {
                EmptyView()
            } else {
                Button("Close", action: close)
                    .keyboardShortcut(.cancelAction)
                    .opacity(0).allowsHitTesting(false).accessibilityHidden(true)
            }
        }
    }
}

extension View {
    func searchPageBackground() -> some View { background(Palette.bg.ignoresSafeArea()) }
}
