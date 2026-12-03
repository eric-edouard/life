import LifeConnector
import SwiftUI

/// Sub-screens reachable inside the native Settings sheet (`SettingsScreen`).
enum SettingsDestination: Hashable {
    case connection
    case diagnostics
    case backup
    case pair
}

/// Proper native Settings screen presented over the thread (`OutsideThread.settings`), replacing inline settings turns.
/// Hosts every live setting group plus native push navigation into Connection, Diagnostics, Backup, and Pair with Mac.
struct SettingsScreen: View {
    var initial: SettingsDestination?
    @Environment(\.dismiss) private var dismiss
    @State private var path: [SettingsDestination] = []

    var body: some View {
        NavigationStack(path: $path) {
            scrollPage {
                LiveSettingsBlock(open: { path.append($0) })
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { CloseItem { dismiss() } }
            .navigationDestination(for: SettingsDestination.self) { destination in
                destinationView(destination)
            }
        }
        .background(Palette.sheet)
        .presentationBackground(Palette.sheet)
        .onAppear {
            if let initial, path.isEmpty { path = [initial] }
        }
        .notesOpening(.settings)
        .accessibilityIdentifier("settings.sheet")
    }

    @ViewBuilder private func destinationView(_ destination: SettingsDestination) -> some View {
        switch destination {
        case .connection:
            scrollPage {
                LiveSettingsBlock(keys: ["connection"], open: { path.append($0) })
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

    private func scrollPage<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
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
