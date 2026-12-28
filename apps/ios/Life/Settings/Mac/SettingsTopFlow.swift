import LifeNavigation
import LifeTransport
import LifeUI
import SwiftUI

/// The original computer overview page at the top of Settings on the Mac.
/// Runs the exact shared `overview-page.html` + `overview.js` under `?in=app` with its own headline, detail,
/// cream button, Activity, Settings, full-width animated map, panels, notices, and transitions.
struct SettingsTopFlow: View {
    @Binding var isFullPane: Bool
    var fullPaneHeight: CGFloat = 760
    var onDialogOpen: @MainActor () -> Void = {}

    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var phase
    @Environment(\.isTopLayer) private var isTopLayer
    @Environment(\.colorScheme) private var colorScheme

    @State private var surface: OverviewBridge.Surface = .other
    @State private var cssHeight: CGFloat = 760
    @State private var paneWidth: CGFloat = 1100

    private static let maxMapWidth: CGFloat = 1240
    private static let mapBreakpoint: CGFloat = 860

    private var pageZoom: CGFloat {
        guard !isFullPane, paneWidth > 0, paneWidth < Self.mapBreakpoint else { return 1 }
        return max(0.5, paneWidth / Self.mapBreakpoint)
    }

    private var isSeen: Bool {
        phase == .active && isTopLayer && door.settingsPath.isEmpty
            && door.modals.allSatisfy { $0.what.modalNavigation == .settings }
    }

    var body: some View {
        OverviewWebView(
            colorScheme: colorScheme,
            isFullPane: isFullPane,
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
            onSurface: { next in
                surface = next
                isFullPane = next.isFullPane
            },
            onHeight: { next in
                if abs(cssHeight - next) > 1 {
                    cssHeight = next
                }
            },
            onDialogOpen: onDialogOpen,
            openDestination: openDestination
        )
        .frame(
            maxWidth: isFullPane ? .infinity : Self.maxMapWidth
        )
        .frame(height: isFullPane ? max(320, fullPaneHeight) : max(240, ceil(cssHeight * pageZoom)))
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: CGFloat.self) {
            $0.size.width
        } action: { width in
            if width > 0, abs(paneWidth - width) > 1 {
                paneWidth = width
            }
        }
        .onChange(of: life.pairedLife?.generation) {
            surface = .other
            isFullPane = false
        }
    }

    private func openDestination(_ destination: OverviewBridge.Destination) {
        switch destination {
        case .reconnectNetwork(let network, let label):
            door.openSettings(.reconnectNetwork(source: network, label: label), zoom: .system)
        case .messagingNetworks:
            door.openSettings(.messagingNetworks, zoom: .system)
        case .aiUsage:
            door.openSettings(.area(.aiUsage), zoom: .system)
        case .computerBackup:
            door.open(.computerBackup, zoom: .system)
        case .finishAtComputer(let step):
            door.open(.finishAtComputer(step), zoom: .system)
        case .setupStep(let id, let isRepair):
            door.open(.setupStep(.init(id: id, isRepair: isRepair)), zoom: .system)
        }
    }
}
