import LifeNavigation
import LifeTransport
import LifeUI
import SwiftUI

/// The original computer overview page hosted as a self-contained pane view on the Mac.
/// Runs the exact shared `overview-page.html` + `overview.js` under `?in=app` with its own headline, detail,
/// cream button, Activity, full-width animated map, panels, notices, and transitions.
/// Currently given a fixed height while sitting in `SettingsTopFlow`'s slot; the desktop Settings layout moves it
/// into its own full-height pane (`fixedHeight: nil`).
struct SettingsTopFlow: View {
    var fixedHeight: CGFloat? = 760

    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var phase
    @Environment(\.isTopLayer) private var isTopLayer
    @Environment(\.colorScheme) private var colorScheme

    @State private var paneWidth: CGFloat = 1100

    /// The page switches to narrow lists at `max-width: 860px` (inclusive), so zoom targets 864.
    private static let mapTargetWidth: CGFloat = 864
    private static let minZoom: CGFloat = 0.95

    private var pageZoom: CGFloat {
        guard paneWidth > 0, paneWidth < Self.mapTargetWidth else { return 1 }
        return max(Self.minZoom, paneWidth / Self.mapTargetWidth)
    }

    private var isSeen: Bool {
        phase == .active && isTopLayer && door.settingsPath.isEmpty
            && door.modals.allSatisfy { $0.what.modalNavigation == .settings }
    }

    var body: some View {
        OverviewWebView(
            colorScheme: colorScheme,
            isSeen: isSeen,
            pageZoom: pageZoom,
            pairingGeneration: life.pairedLife?.generation,
            send: { method, path, query, body, contentType, timeout in
                guard let paired = life.pairedLife else {
                    return OverviewHTTPResponse(
                        statusCode: 401,
                        contentType: "text/plain; charset=utf-8",
                        data: Data("not paired".utf8))
                }
                return try await life.overviewRequest(
                    method: method, path: path, query: query, body: body, contentType: contentType,
                    timeout: timeout, for: paired.target)
            },
            openDestination: openDestination
        )
        .frame(maxWidth: .infinity, maxHeight: fixedHeight == nil ? .infinity : nil)
        .frame(height: fixedHeight)
        .onGeometryChange(for: CGFloat.self) {
            $0.size.width
        } action: { width in
            if width > 0, abs(paneWidth - width) > 1 {
                paneWidth = width
            }
        }
    }

    private func openDestination(_ destination: OverviewBridge.Destination) {
        switch destination {
        case .settings(let path):
            door.openSettings(path, zoom: .system)
        case .computerBackup:
            door.open(.computerBackup, zoom: .system)
        case .finishAtComputer(let step):
            door.open(.finishAtComputer(step), zoom: .system)
        case .setupStep(let id, let isRepair):
            door.open(.setupStep(.init(id: id, isRepair: isRepair)), zoom: .system)
        }
    }
}
