import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A chat page's native navigation bar: the system's own Back button, then who it is with (`.topBarLeading`), then
/// each of its networks' own app (`.topBarTrailing`), several in one glass. Keeping the native bar gives every pose
/// the exact same Back button and native swipe-back as Pendant, Settings, Ask and Matter (the owner, 2 Jan 2027).
struct ChatPageBar: ViewModifier {
    let head: ChatPageHead
    var zoomFrom: String?
    @Environment(\.isEveryAppInstalled) private var isEveryAppInstalled
    @Environment(\.pageZoom) private var pageZoom
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var barPlaces = BarButtonPlaces()

    /// The networks whose app is on the phone; one whose link isn't read yet keeps its place.
    private var opens: [ChatNetworkOpen] {
        head.opens.filter { one in
            one.open?.isShown(isInstalled: { isAppInstalled($0, isEveryAppInstalled: isEveryAppInstalled) }) ?? true
        }
    }

    @ViewBuilder private var headButton: some View {
        let sized =
            head
            .frame(maxWidth: 220, alignment: .leading)
            .fixedSize(horizontal: true, vertical: false)
        if let zoomFrom {
            sized.zoomPlace(zoomFrom, in: barPlaces) { isTopLayer }
        } else {
            sized
        }
    }

    func body(content: Content) -> some View {
        content
            .background {
                if let pageZoom {
                    BarZoomSources(places: barPlaces, zoom: pageZoom)
                }
            }
            .toolbar(.visible, for: .navigationBar)
            .navigationBarTitleDisplayMode(.inline)
            .midScreenSwipeBack()
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    headButton
                }
                .sharedBackgroundVisibility(.hidden)
                if !opens.isEmpty {
                    ToolbarItem(placement: .topBarTrailing) {
                        ChatOpenButtons(opens: opens)
                    }
                    .sharedBackgroundVisibility(.hidden)
                }
            }
            .onDisappear {
                UIApplication.shared.sendAction(
                    #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }
    }
}

/// His apps with them, side by side in one glass: close together, so the name has the room.
private struct ChatOpenButtons: View {
    let opens: [ChatNetworkOpen]

    /// One alone is a round button; several share a capsule.
    private static func width(of count: Int) -> CGFloat {
        count == 1 ? Metrics.tapTarget : CGFloat(count) * each + 2 * end
    }
    private static let each: CGFloat = 38
    private static let end = Metrics.Spacing.xs

    var body: some View {
        HStack(spacing: Metrics.Spacing.zero) {
            ForEach(opens) { one in
                ChatOpenButton(network: one.network, open: one.open).frame(maxWidth: .infinity)
            }
        }
        .padding(.horizontal, opens.count == 1 ? 0 : Self.end)
        .frame(width: Self.width(of: opens.count), height: Metrics.tapTarget)
        .glassEffect(.bar.interactive(), in: .capsule)
    }
}

/// One network's mark in the bar, alone (the owner, 23 Dec 2026: no arrow): its own chat, in its own app.
private struct ChatOpenButton: View {
    let network: String
    /// Nil until the page is read: in its place, not pressable yet.
    let open: ChatOpen?
    @Environment(Toasts.self) private var toasts: Toasts?

    var body: some View {
        Button {
            if let open { ChatOpenLink.follow(open, toasts: toasts) }
        } label: {
            NetworkMark(network: network, size: kOpenMark)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(open == nil)
        .accessibilityLabel(open?.label ?? "Open in \(NetworkName.name(network))")
        .accessibilityHint("Opens another app")
    }
}

private let kOpenMark: CGFloat = 22
