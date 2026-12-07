import LifeConnector
import SwiftUI

/// One part of the phone's settings, by the key Life's settings block names it with (`LiveSettingsBlock`); the last
/// four are also pages of the Settings screen (`SettingsContent.destinationView`).
enum SettingsKey: String, Hashable {
    case needs, faceid, appear, aura, dictation, pendant, allows, help
    case connection, diagnostics, backup, pair
}

/// Reusable native Settings root content (can be pushed inside `PendantView`'s `NavigationStack` or presented directly
/// by `SettingsScreen` for deep-links like `life://pair` or offline Connection shortcuts).
struct SettingsContent: View {
    let openDestination: (SettingsKey) -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                LiveSettingsBlock(open: openDestination)
            }
            .padding(.horizontal, Metrics.gutter)
            .padding(.vertical, Metrics.Spacing.l)
            .readingWidth()
        }
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .background(Palette.sheet)
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .notesOpening(.settings)
        .accessibilityIdentifier("settings.sheet")
    }

    /// A Settings page: its part of the settings block, under its title.
    @ViewBuilder static func destinationView(
        _ destination: SettingsKey, openDestination: @escaping (SettingsKey) -> Void
    ) -> some View {
        let page = scrollPage { LiveSettingsBlock(keys: [destination], open: openDestination) }
            .navigationTitle(destination.pageTitle).navigationBarTitleDisplayMode(.inline)
        switch destination {
        case .connection: page.notesOpening(.connection)
        case .diagnostics: page.notesOpening(.diagnostics)
        default: page
        }
    }

    private static func scrollPage<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                content()
            }
            .padding(.horizontal, Metrics.gutter)
            .padding(.vertical, Metrics.Spacing.l)
            .readingWidth()
        }
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .background(Palette.sheet)
    }
}

/// Standalone native Settings screen presented over the thread (`OutsideThread.settings`) for deep-links and
/// offline connection recovery.
struct SettingsScreen: View {
    var initial: SettingsKey?
    @Environment(\.dismiss) private var dismiss
    @State private var path: [SettingsKey] = []

    var body: some View {
        NavigationStack(path: $path) {
            SettingsContent { path.append($0) }
                .toolbar { CloseItem { dismiss() } }
                .navigationDestination(for: SettingsKey.self) { destination in
                    SettingsContent.destinationView(destination) { path.append($0) }
                }
        }
        .background(Palette.sheet)
        .presentationBackground(Palette.sheet)
        .onAppear {
            if let initial, path.isEmpty { path = [initial] }
        }
    }
}

extension SettingsKey {
    /// The title of its Settings page.
    var pageTitle: String {
        switch self {
        case .connection: "Connection"
        case .diagnostics: "Diagnostics"
        case .backup: "Backup"
        case .pair: "Pair with Mac"
        default: "Settings"
        }
    }
}
