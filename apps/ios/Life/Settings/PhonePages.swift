import LifeNavigation
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// The pages Settings holds on the phone itself, not settings of Life's: how it reaches the Mac and the server, what it
/// allows. `settings/<page>` opens one.
extension PhonePage {
    var title: String {
        switch self {
        case .permissions: "This phone allows"
        case .connection: GlanceCopy.connection
        case .diagnostics: "Diagnostics"
        case .phoneBackup: "Backup"
        case .pair: GlanceCopy.pairWithYourComputer
        }
    }

    var symbol: String {
        switch self {
        case .permissions: "hand.raised"
        case .connection: "antenna.radiowaves.left.and.right"
        case .diagnostics: "stethoscope"
        case .phoneBackup: "externaldrive"
        case .pair: "qrcode"
        }
    }

    @ViewBuilder var view: some View {
        switch self {
        case .connection: ComputerConnectionPage()
        case .diagnostics: DiagnosticsPage()
        case .permissions:
            page {
                PermissionsPage()
                SkipSetupStep(place: .page(.phone(.permissions)))
            }
        case .phoneBackup: page { BackupView() }
        case .pair: page { PairingCard() }
        }
    }

    private func page(@ViewBuilder _ content: () -> some View) -> some View {
        SettingsScroll(content: content).navigationTitle(title).navigationBarTitleDisplayMode(.inline)
    }
}

/// The setup list's rows and words (`PhoneAccess`): Allow before it was asked, Settings when limited or off. The
/// pendant is paired from its own page.
private struct PermissionsPage: View {
    @Environment(CaptureStore.self) private var capture
    @Environment(AppleHealthReader.self) private var appleHealth
    @Environment(SyncStore.self) private var sync
    @Environment(LifeThread.self) private var thread
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    /// The app's own, so setup hears of his Allow here.
    private var permissions: PermissionsStore { onboarding.permissions }

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            ForEach(PhoneAccess.allCases.filter { $0 != .health || AppleHealthReader.isAvailable }, id: \.self) {
                permission($0)
            }
        }
        .card()
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await permissions.refresh(noting: thread)
        }
    }

    private func permission(_ access: PhoneAccess) -> some View {
        let status = permissions.status(
            access, hasPendant: capture.hasKnownPendant, hasNoPendant: onboarding.record.hasNoPendant)
        let kind = PermissionsStore.kind(access)
        return Row(
            title: access.title, icon: access.symbol, detail: access.line(status),
            state: kind.flatMap { permissions.asks[$0] } ?? .known
        ) {
            if status == .notAsked, let kind {
                RowButton(title: access.allow) {
                    Task {
                        await permissions.ask(kind)
                        if kind == .appleHealth { await appleHealth.sync(sync.client) }
                    }
                }
            } else if PhoneAccess.needsSettings(status) {
                RowButton(title: GlanceCopy.settings) {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
            } else if status == .allowed || status == .asked {
                StateMark(glyph: .ok, word: GlanceCopy.on)
            }
        }
        .accessibilityIdentifier("pendant.settings.\(access.rawValue)")
    }
}
