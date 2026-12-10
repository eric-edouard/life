import AppKit
import LifeAppCore
import LifeAppWire
import Observation
import SwiftUI

/// Life's setup window: the steps a Mac needs before Life runs on it (the approved design,
/// `docs/design/2026-11-28-onboarding`), at the step he last reached. One window kept between openings, a page per step
/// (`SetupSteps.swift`); sign-ins and payments open in his own browser, where his passwords are.
enum SetupWindow {
    /// The window and its model, kept between openings: opening setup again brings back the same one, with its place in the
    /// steps.
    @MainActor private static var window: NSWindow?
    @MainActor private static var setup: Setup?

    /// Setup, at the step he last reached or at `step`'s id (the menu's phone step), and reading again while it is open.
    @MainActor
    static func show(supervisor: Supervisor, step: String? = nil) {
        if let window, let setup {
            setup.jump(to: SetupStep.opened(step, setup.catalog))
            NSApp.activate()
            window.makeKeyAndOrderFront(nil)
            Task { await setup.start() }
            return
        }
        let setup = Setup(
            supervisor: supervisor, step: SetupStep.opened(step, supervisor.info?.setup ?? .builtIn),
            host: .mac(supervisor: supervisor))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 780, height: 620),
            styleMask: [.titled, .closable, .fullSizeContentView], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .darkAqua)
        window.title = "Life"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.backgroundColor = .black
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: SetupView(setup: setup))
        window.center()
        self.window = window
        self.setup = setup
        // However it closes (his hand, the phone pairing), the window stops reading the helper: nothing runs for a window
        // nobody sees.
        NotificationCenter.default.addObserver(
            forName: NSWindow.willCloseNotification, object: window, queue: .main
        ) { _ in MainActor.assumeIsolated { setup.pause() } }
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        Task { await setup.start() }
    }

    /// Closed from the inside: the phone paired, and its step says this window closes.
    @MainActor
    static func close() {
        window?.close()
    }
}

/// The window's content: the step he is on, drawn over the brand's black.
struct SetupView: View {
    let setup: Setup

    var body: some View {
        VStack(spacing: 0) {
            // The title bar is transparent: the traffic lights keep their band, and the page starts under it.
            Color.clear.frame(height: 32)
            step
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Brand.bg)
        .foregroundStyle(Brand.fg)
        .environment(\.colorScheme, .dark)
    }

    @ViewBuilder private var step: some View {
        switch setup.step {
        case .computer: ComputerStep(setup: setup)
        case .you: YouStep(setup: setup)
        case .ai: AIStep(setup: setup)
        case .langs: LangsStep(setup: setup)
        case .sources: SourcesStep(setup: setup)
        case .messaging: MessagingStep(setup: setup)
        case .far: FarStep(setup: setup)
        case .backup: BackupStep(setup: setup)
        case .phone: PhoneStep(setup: setup)
        case .address: AddressStep(setup: setup)
        }
    }
}

extension SetupHost {
    /// This Mac's: the helper, his default browser, the setup window, the app's own defaults.
    static func mac(supervisor: Supervisor) -> SetupHost {
        SetupHost(
            run: { await Helper.run($0, input: $1) },
            stream: { await Helper.stream($0, $1) },
            computer: { await Helper.computer() },
            languageMode: { await Helper.languageMode(languages: $0, capable: $1) },
            icloudAccounts: {
                await Helper.run(
                    executable: URL(filePath: "/usr/bin/env"), ["defaults", "read", "MobileMeAccounts", "Accounts"],
                    environment: Helper.toolEnvironment
                ).out
            },
            open: { Browser.open($0) },
            activate: { NSApp.activate() },
            closeWindow: { SetupWindow.close() },
            signIn: { network, title, done in
                NetworkSignInWindow.show(network: network, title: title, supervisor: supervisor, onDone: done)
            },
            qrImage: { QR.image($0) },
            defaults: .standard)
    }
}
