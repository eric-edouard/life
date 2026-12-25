import LifeWire
import LifeUI
import SwiftUI

/// A chat page's bar: who it is with, leading; each of its networks' own app, trailing, several in one glass.
struct ChatPageBar: ViewModifier {
    let head: ChatPageHead
    var zoomFrom: String?
    @Environment(\.isEveryAppInstalled) private var isEveryAppInstalled
    @Environment(\.pageZoom) private var zoom
    /// The page's width, and where the head's words begin and must end, all as the bar laid them out: on the Duo the
    /// clock and the island share its row, which no width says.
    @State private var width = Self.windowWidth
    @State private var start: CGFloat?
    @State private var end: Measured?
    /// The name's room on this page, by how the bar is laid out: the name opens in it, and only ever gives some back.
    @State private var rooms: [[CGFloat]: CGFloat] = [:]
    /// The room found, by the page's width and how many apps stand beside it: the next chat opens with it.
    @MainActor private static var known: [[CGFloat]: CGFloat] = [:]
    private var key: [CGFloat] { [width, CGFloat(opens.count)] }
    /// A place in the bar, good only while the bar is as it was then: folded or turned, the Duo lays out another one.
    nonisolated private struct Measured: Equatable {
        let at: CGFloat
        let key: [CGFloat]
    }

    private var wordsRoom: CGFloat { rooms[key] ?? Self.known[key] ?? expected }

    private var fitted: ChatPageHead {
        var head = head
        head.wordsRoom = wordsRoom
        return head
    }

    /// What the bar leaves the name between Back and the apps, right from the first frame: a long name never opens cut and
    /// then grows (the owner, 23 Dec 2026). On a page wider than any iPhone but the Duo's, less by what may share its
    /// row: the bar folds apps it has no room for into "…", and then says no more where they stood.
    private var expected: CGFloat {
        let edges = 2 * Metrics.Spacing.l + Metrics.tapTarget + Metrics.Spacing.m
        let shared = width > Self.widestPlain ? Metrics.tapTarget + Metrics.Spacing.m : 0
        let taken = edges + (opens.isEmpty ? 0 : ChatOpenButtons.width(of: opens.count) + Self.gap) + shared
        return max(width - taken - ChatPageHead.besideWords, 0)
    }

    /// From the head's leading edge to the apps, past a small gap; nil before the bar is laid out.
    private var room: CGFloat? {
        let apps = end?.key == key ? end?.at : nil
        guard let start, let end = opens.isEmpty ? width - Metrics.Spacing.l : apps, end > start else { return nil }
        return max(end - start - (opens.isEmpty ? 0 : Self.gap) - ChatPageHead.besideWords, 0)
    }
    /// The least between the head's glass and the apps'.
    private static let gap = Metrics.Spacing.l
    /// The widest iPhone's page, the Duo's aside.
    private static let widestPlain: CGFloat = 440

    private static let rest = Duration.milliseconds(300)

    /// Before the page is laid out, its window's.
    private static var windowWidth: CGFloat {
        UIApplication.shared.connectedScenes.lazy.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.bounds.width
            ?? 0
    }

    /// The networks whose app is on the phone; one whose link isn't read yet keeps its place.
    private var opens: [ChatNetworkOpen] {
        head.opens.filter { one in
            one.open?.isShown(isInstalled: { isAppInstalled($0, isEveryAppInstalled: isEveryAppInstalled) }) ?? true
        }
    }

    func body(content: Content) -> some View {
        content.onGeometryChange(for: CGFloat.self) {
            $0.size.width
        } action: {
            width = $0
        }
        // Sliding or zooming in, the bar's parts say where they pass, not where they stand.
        .task(id: key + [room ?? 0]) {
            guard let room, (try? await Task.sleep(for: Self.rest)) != nil else { return }
            Self.known[key] = room
            // Less than it opened with: the apps would fold away. More: the next chat's, this one's name stands still.
            if room < wordsRoom - 1 { Motion.animate(Motion.standard) { rooms[key] = room } }
        }
        .onChange(of: key, initial: true) { rooms[key] = wordsRoom }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                fitted.onGeometryChange(for: CGFloat.self) {
                    $0.frame(in: .global).minX.rounded()
                } action: {
                    start = $0
                }
            }
            .fillingItsGlass()
            .sharedBackgroundVisibility(head.followsLogo ? .hidden : .automatic)
            .matchedZoom(zoomFrom, in: zoom)
            if !opens.isEmpty {
                ToolbarItem(placement: .topBarTrailing) {
                    ChatOpenButtons(opens: opens).onGeometryChange(for: Measured.self) { [key] in
                        Measured(at: $0.frame(in: .global).minX.rounded(), key: key)
                    } action: {
                        end = $0
                    }
                }
                .fillingItsGlass()
                .staysOnTop()
            }
        }
    }
}

/// His apps with them, side by side in one glass: closer than the bar sets its own buttons, so the name has the room.
private struct ChatOpenButtons: View {
    let opens: [ChatNetworkOpen]

    /// One alone is the bar's own round button; several share a capsule.
    static func width(of count: Int) -> CGFloat {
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

extension ToolbarContent {
    /// In the top bar on every pose: on the Duo's rail, with Back, Pendant and Settings, they fell into its "…".
    @ToolbarContentBuilder fileprivate func staysOnTop() -> some ToolbarContent {
        if #available(iOS 27.1, *) { axisBehavior(.horizontalOnly) } else { self }
    }

    /// Its view reaches the glass's edge, so a face can sit concentric with it (iOS 27); before, the bar's own margins stay.
    @ToolbarContentBuilder fileprivate func fillingItsGlass() -> some ToolbarContent {
        if #available(iOS 27.0, *) { contentMarginsRemoved() } else { self }
    }

    @ToolbarContentBuilder fileprivate func matchedZoom(_ source: String?, in zoom: Namespace.ID?)
        -> some ToolbarContent
    {
        if let source, let zoom {
            matchedTransitionSource(id: source, in: zoom)
        } else {
            self
        }
    }
}
