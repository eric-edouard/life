import LifeUI
import SwiftUI

/// Where each button of a page's bar stands on the screen, by its zoom's id. Read by `BarZoomSources` alone: a swipe
/// between the tabs moves them every frame, and never draws the bar again.
@MainActor @Observable final class BarButtonPlaces {
    fileprivate var centers: [String: CGPoint] = [:]
}

/// A page grows out of a faint circle behind its bar's button, never out of the bar's own item: the system keeps a
/// zoom's source hidden while its page is up, and the Back or gear that took that item's place stayed hidden with it.
/// Drawn, and under the bar: from a clear one, or one kept below the bar, the page grew from the screen's middle.
struct BarZoomSources: View {
    /// Too faint to see, enough for the system to find.
    private static let faint = 0.02

    let places: BarButtonPlaces
    let zoom: Namespace.ID

    var body: some View {
        GeometryReader { room in
            let page = room.frame(in: .global)
            ForEach(places.centers.keys.sorted(), id: \.self) { id in
                let button = places.centers[id] ?? .zero
                Circle().fill(Palette.fg.opacity(Self.faint))
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    .matchedTransitionSource(id: id, in: zoom)
                    .position(x: button.x - page.minX, y: button.y - page.minY)
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

extension View {
    /// A bar's button whose page grows out of it (`BarZoomSources`). Its place counts only while its own page is in front:
    /// under another the system parks the bar's buttons in its corner, and a page closing toward the corner jumps aside
    /// first.
    func zoomPlace(_ id: String, in places: BarButtonPlaces, whileFront isFront: @escaping () -> Bool) -> some View {
        onGeometryChange(for: CGPoint.self) {
            let frame = $0.frame(in: .global)
            return CGPoint(x: frame.midX, y: frame.midY)
        } action: { center in
            guard isFront() else { return }
            let prev = places.centers[id]
            if prev.map({ abs($0.x - center.x) > 0.5 || abs($0.y - center.y) > 0.5 }) ?? true {
                places.centers[id] = center
            }
        }
    }

    /// Permanently mounted zoom anchor inside a `NavigationStack` layer for the detached bottom-right Search button in
    /// `CompactTabs`, so the native `.zoom` transition never loses its source when `CompactTabs` fades out on push.
    func compactSearchZoomSource(scope: String) -> some View {
        modifier(CompactSearchZoomSource(scope: scope))
    }
}

struct CompactSearchZoomSource: ViewModifier {
    private static let faint = 0.02

    let scope: String
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.pageZoom) private var zoom
    @Environment(\.systemRailEdge) private var rail

    static func zoomID(_ scope: String) -> String { "search.compact.\(scope)" }

    func body(content: Content) -> some View {
        content.overlay {
            if rail == nil, let zoom, let center = door.compactSearchCenter {
                GeometryReader { room in
                    let page = room.frame(in: .global)
                    Circle().fill(Palette.fg.opacity(Self.faint))
                        .frame(width: Metrics.disc, height: Metrics.disc)
                        .matchedTransitionSource(id: Self.zoomID(scope), in: zoom)
                        .position(x: center.x - page.minX, y: center.y - page.minY)
                }
                .ignoresSafeArea()
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
        }
    }
}
