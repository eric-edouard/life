import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeTransport
import LifeUI
import SwiftUI

/// The original shared computer overview page (`overview-page.html?in=app`) filling the full Settings pane on Mac.
/// Stays mounted and paused (`life:seen` false) behind area pages so returning shows the map without replaying its
/// opening. Shows `SettingsAlertCard(.outOfReach)` centred when `life.isOutOfReach` holds.
struct OverviewPane: View {
    let isVisible: Bool
    let hasLeadingButton: Bool
    let closeOverlayTrigger: Int
    let onOverlayStateChanged: @MainActor (Bool) -> Void
    let onEscape: @MainActor () -> Void
    let onOpenDestination: @MainActor (OverviewBridge.Destination) -> Void

    @Environment(HostUpdates.self) private var hostUpdates: HostUpdates
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var colorScheme

    @State private var paneWidth: CGFloat = 1100

    private var pageZoom: CGFloat {
        CGFloat(OverviewNodeSettings.zoom(forWidth: Double(paneWidth)))
    }

    private var isSeen: Bool {
        phase == .active && isVisible && door.modals.isEmpty
    }

    private var showsOutOfReachCard: Bool {
        life.isOutOfReach && !hostUpdates.isUpdatingComputer
    }

    var body: some View {
        ZStack {
            OverviewWebView(
                colorScheme: colorScheme,
                isSeen: isSeen,
                hasLeadingButton: hasLeadingButton,
                closeOverlayTrigger: closeOverlayTrigger,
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
                openDestination: onOpenDestination,
                onOverlayStateChanged: onOverlayStateChanged,
                onEscape: onEscape
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .opacity(showsOutOfReachCard ? 0 : 1)
            .allowsHitTesting(!showsOutOfReachCard)

            if showsOutOfReachCard {
                SettingsAlertCard(
                    alert: life.isOffline ? .offline : life.isUnknownPhone ? .unknownPhone : .outOfReach, isOwn: true
                )
                .frame(maxWidth: Metrics.cardReadingWidth)
                .padding(Metrics.Spacing.xl)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onGeometryChange(for: CGFloat.self) {
            $0.size.width
        } action: { width in
            if width > 0, abs(paneWidth - width) > 1 {
                paneWidth = width
            }
        }
    }
}
