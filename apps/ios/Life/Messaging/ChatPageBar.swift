import LifeWire
import LifeUI
import SwiftUI

/// A chat page's bar: who it is with, leading; each of its networks' own app, trailing, several in one glass.
struct ChatPageBar: ViewModifier {
    let head: ChatPageHead
    @Environment(\.isEveryAppInstalled) private var isEveryAppInstalled

    /// The networks whose app is on the phone; one whose link isn't read yet keeps its place.
    private var opens: [ChatNetworkOpen] {
        head.opens.filter { one in
            one.open?.isShown(isInstalled: { isAppInstalled($0, isEveryAppInstalled: isEveryAppInstalled) }) ?? true
        }
    }

    func body(content: Content) -> some View {
        content.toolbar {
            ToolbarItem(placement: .topBarLeading) { head }.fillingItsGlass()
            if !opens.isEmpty {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    ForEach(opens) { ChatOpenButton(network: $0.network, open: $0.open) }
                }
                .prefersVerticalRail()
            }
        }
    }
}

/// One network's mark in the bar with the open mark beside it: its own chat, in its own app.
private struct ChatOpenButton: View {
    let network: String
    /// Nil until the page is read: in its place, not pressable yet.
    let open: ChatOpen?
    @Environment(Toasts.self) private var toasts: Toasts?

    var body: some View {
        Button {
            if let open { ChatOpenLink.follow(open, toasts: toasts) }
        } label: {
            HStack(spacing: Metrics.Spacing.optical) {
                NetworkMark(network: network, size: kOpenMark)
                Glyph(.open, size: kOpenArrow).foregroundStyle(Palette.muted)
            }
            .frame(minWidth: ChatPageHead.openWidth, minHeight: Metrics.Spacing.xl)
            .contentShape(.rect)
        }
        .disabled(open == nil)
        .accessibilityLabel(open?.label ?? "Open in \(NetworkName.name(network))")
        .accessibilityHint("Opens another app")
    }
}

private let kOpenMark: CGFloat = 20
private let kOpenArrow: CGFloat = 12

extension ToolbarContent {
    /// Its view reaches the glass's edge, so a face can sit concentric with it (iOS 27); before, the bar's own margins stay.
    @ToolbarContentBuilder fileprivate func fillingItsGlass() -> some ToolbarContent {
        if #available(iOS 27.0, *) { contentMarginsRemoved() } else { self }
    }
}
