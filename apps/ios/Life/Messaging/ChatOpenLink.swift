import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A chat's open link (`ChatOpen`, §9.2) in the one open-in-app look: shown only when an app on the phone takes it
/// (`ChatOpen.isShown`, its scheme in `LSApplicationQueriesSchemes`). A tap opens the exact thread; an `https` link
/// opens only in its app (`.universalLinksOnly`), never Safari, and when it can't, the app's root does. When nothing
/// opens (the app gone since, or the gallery's every-app pretence), a quiet line under it names the app, until the
/// phone comes back to Life (he may have installed it meanwhile). A sheet covers toasts, so the line stays here; the bar
/// and a message's menu use one (`follow`).
struct ChatOpenLink: View {
    let open: ChatOpen
    @Environment(\.isEveryAppInstalled) private var isEveryAppInstalled
    @Environment(\.scenePhase) private var scenePhase
    @State private var isMissing = false

    var body: some View {
        if open.isShown(isInstalled: { isAppInstalled($0, isEveryAppInstalled: isEveryAppInstalled) }) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                OpenInAppLink(open.label, url: open.url)
                    .buttonStyle(.plain)
                    .environment(
                        \.openURL,
                        OpenURLAction { _ in
                            openChat()
                            return .handled
                        }
                    )
                if isMissing { Text(missing).font(.meta).foregroundStyle(Palette.muted).appears(Motion.fade) }
            }
            .motion(Motion.standard, value: isMissing)
            .onChange(of: scenePhase) { _, phase in if phase == .active { isMissing = false } }
        }
    }

    private var missing: String { Self.missing(open) }
    private static func missing(_ open: ChatOpen) -> String {
        "\(open.appName) isn’t on this \(DestinationCopy.phone)"
    }

    /// Opens the link, else its app's root; false when neither opens or the link targets a blank SMS/iMessage recipient.
    static func opens(_ open: ChatOpen) async -> Bool {
        let app = UIApplication.shared
        if let url = open.safeURL,
            await app.open(url, options: open.isUniversal ? [.universalLinksOnly: true] : [:])
        {
            return true
        }
        guard let fallback = open.safeFallback else { return false }
        return await app.open(fallback)
    }

    /// A tap with no room for words under it (the bar's, a menu's): opens it, or a toast names the app.
    static func follow(_ open: ChatOpen, toasts: Toasts?) {
        Task {
            guard !(await opens(open)) else { return }
            toasts?.post(Toast(mark: .alert, title: missing(open)), about: .notice(missing(open)), stay: .seconds(5))
        }
    }

    private func openChat() {
        Task {
            isMissing = !(await Self.opens(open))
            if isMissing { AccessibilityNotification.Announcement(missing).post() }
        }
    }

}
