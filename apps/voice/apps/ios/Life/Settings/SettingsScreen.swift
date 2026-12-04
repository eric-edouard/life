import LifeConnector
import SwiftUI

/// Sub-screens reachable inside the native Settings screen (`SettingsScreen` and pushed from `PendantScreen`).
enum SettingsDestination: Hashable {
    case connection
    case diagnostics
    case backup
    case pair
}

/// Reusable native Settings root content (can be pushed inside `PendantView`'s `NavigationStack` or presented directly
/// by `SettingsScreen` for deep-links like `life://pair` or offline Connection shortcuts).
struct SettingsContent: View {
    let openDestination: (SettingsDestination) -> Void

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

    @ViewBuilder static func destinationView(
        _ destination: SettingsDestination,
        openDestination: @escaping (SettingsDestination) -> Void
    ) -> some View {
        switch destination {
        case .connection:
            scrollPage {
                LiveSettingsBlock(keys: ["connection"], open: openDestination)
            }
            .navigationTitle("Connection")
            .navigationBarTitleDisplayMode(.inline)
            .notesOpening(.connection)
        case .diagnostics:
            scrollPage {
                DiagnosticsView()
            }
            .navigationTitle("Diagnostics")
            .navigationBarTitleDisplayMode(.inline)
            .notesOpening(.diagnostics)
        case .backup:
            scrollPage {
                BackupView()
            }
            .navigationTitle("Backup")
            .navigationBarTitleDisplayMode(.inline)
        case .pair:
            scrollPage {
                PairingCard()
            }
            .navigationTitle("Pair with Mac")
            .navigationBarTitleDisplayMode(.inline)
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
    var initial: SettingsDestination?
    @Environment(\.dismiss) private var dismiss
    @State private var path: [SettingsDestination] = []

    var body: some View {
        NavigationStack(path: $path) {
            SettingsContent { path.append($0) }
                .toolbar { CloseItem { dismiss() } }
                .navigationDestination(for: SettingsDestination.self) { destination in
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
