import LifeConnector
import LifeUI
import SwiftUI

/// The pages Settings holds on the phone itself, not settings of Life's: how it reaches the Mac and the server, what it
/// allows. `settings/<page>` opens one.
enum PhonePage: String, Hashable, CaseIterable {
    case messaging, permissions, connection, diagnostics, backup, pair

    /// The root's rows, in order (Pair opens from Connection and from pairing links).
    static let listed: [PhonePage] = [.messaging, .permissions, .connection, .diagnostics, .backup]

    var title: String {
        switch self {
        case .messaging: "Messaging"
        case .permissions: "This phone allows"
        case .connection: "Connection"
        case .diagnostics: "Diagnostics"
        case .backup: "Backup"
        case .pair: "Pair with your computer"
        }
    }

    var symbol: String {
        switch self {
        case .messaging: "bubble.left.and.bubble.right"
        case .permissions: "hand.raised"
        case .connection: "antenna.radiowaves.left.and.right"
        case .diagnostics: "stethoscope"
        case .backup: "externaldrive"
        case .pair: "qrcode"
        }
    }

    @ViewBuilder func view(open: @escaping (PhonePage) -> Void) -> some View {
        let page = SettingsScroll {
            switch self {
            case .messaging: MessagingSettings()
            case .permissions: PermissionsPage()
            case .connection: ConnectionsPage { open(.pair) }
            case .diagnostics: DiagnosticsView()
            case .backup: BackupView()
            case .pair: PairingCard()
            }
        }
        .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
        switch self {
        case .connection: page.notesOpening(.connection)
        case .diagnostics: page.notesOpening(.diagnostics)
        default: page
        }
    }
}

/// Life and the server, the one that doesn't answer first.
private struct ConnectionsPage: View {
    let pair: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(SyncStore.self) private var sync

    var body: some View {
        let serverFirst = life.link.mark.glyph != .flag && sync.link.mark.glyph == .flag
        ForEach(serverFirst ? [Connection.server, .life] : [.life, .server], id: \.self) { connection in
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text(connection.name).font(.threadStrong).padding(.horizontal, Metrics.Spacing.l)
                    .accessibilityAddTraits(.isHeader)
                ConnectionPage(connection: connection, onPair: pair)
            }
        }
    }
}

/// The setup list's rows and words (`PhoneAccess`): Allow before it was asked, Settings when limited or off. The
/// pendant is paired from its own page.
private struct PermissionsPage: View {
    @State private var permissions = PermissionsStore()
    @Environment(CaptureStore.self) private var capture
    @Environment(AppleHealthReader.self) private var appleHealth
    @Environment(SyncStore.self) private var sync
    @Environment(LifeStore.self) private var life
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        VStack(spacing: 0) {
            ForEach(PhoneAccess.allCases.filter { $0 != .health || AppleHealthReader.isAvailable }, id: \.self) {
                permission($0)
            }
        }
        .card()
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await permissions.refresh(noting: life.thread)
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
                RowButton(title: "Settings") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
            } else if status == .allowed || status == .asked {
                StateMark(glyph: .ok, word: "On")
            }
        }
        .accessibilityIdentifier("pendant.settings.\(access.rawValue)")
    }
}
