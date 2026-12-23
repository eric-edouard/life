import LifeWire
import LifeUI
import SwiftUI

/// A chat page's bar: who it is with, leading; each of its networks' own app, trailing, several in one glass.
struct ChatPageBar: ViewModifier {
    let head: ChatPageHead
    @Environment(\.isEveryAppInstalled) private var isEveryAppInstalled
    /// The page's width, and where the head's words begin and must end, all as the bar laid them out: on the Duo the
    /// clock and the island share its row, which no width says.
    @State private var width: CGFloat = 0
    @State private var start: CGFloat?
    @State private var end: Measured?
    /// The name's room once the bar stands still.
    @State private var settled: Measured?
    /// The room found, by the page's width and how many apps stand beside it: the next chat opens with it.
    @MainActor private static var known: [[CGFloat]: CGFloat] = [:]
    private var key: [CGFloat] { [width, CGFloat(opens.count)] }
    /// A place in the bar, good only while the bar is as it was then: folded or turned, the Duo lays out another one.
    nonisolated private struct Measured: Equatable {
        let at: CGFloat
        let key: [CGFloat]
    }

    private var fitted: ChatPageHead {
        var head = head
        head.wordsRoom = (settled?.key == key ? settled?.at : nil) ?? Self.known[key] ?? careful
        return head
    }

    /// Before it is measured, less than any bar leaves: the bar folds apps it has no room for into "…", and then says
    /// no more where they stood.
    private var careful: CGFloat {
        let taken = CGFloat(opens.count + 2) * (Metrics.tapTarget + Metrics.Spacing.m) + Self.gap
        return min(max(width - taken - ChatPageHead.besideWords, 0), ChatPageHead.firstWords)
    }

    /// From the head's leading edge to the apps, past a small gap; nil before the bar is laid out.
    private var room: CGFloat? {
        let apps = end?.key == key ? end?.at : nil
        guard let start, let end = opens.isEmpty ? width - Metrics.Spacing.l : apps, end > start else { return nil }
        return max(end - start - Self.gap - ChatPageHead.besideWords, 0)
    }
    /// The least between the head's glass and the apps', the apps' own margin in it.
    private static let gap = Metrics.Spacing.xl

    private static let rest = Duration.milliseconds(300)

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
            Motion.animate(Motion.standard) { settled = Measured(at: room, key: key) }
        }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                fitted.onGeometryChange(for: CGFloat.self) {
                    $0.frame(in: .global).minX
                } action: {
                    start = $0
                }
            }
            .fillingItsGlass()
            if !opens.isEmpty {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    ForEach(opens) { one in
                        ChatOpenButton(network: one.network, open: one.open)
                            .onGeometryChange(for: Measured.self) { [key] in
                                Measured(at: $0.frame(in: .global).minX, key: key)
                            } action: {
                                if one.id == opens.first?.id { end = $0 }
                            }
                    }
                }
                .staysOnTop()
            }
        }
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
            NetworkMark(network: network, size: kOpenMark).frame(minHeight: Metrics.Spacing.xl)
                .contentShape(.rect)
        }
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
}
