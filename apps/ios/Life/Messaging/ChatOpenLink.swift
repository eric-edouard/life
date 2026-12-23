import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A chat's open link (`ChatOpen`, §9.2) in the one open-in-app look: shown only when an app on the phone takes it
/// (`ChatOpen.isShown`, its scheme in `LSApplicationQueriesSchemes`). A tap opens the exact thread; an `https` link
/// opens only in its app (`.universalLinksOnly`), never Safari, and when it can't, the app's root does. When nothing
/// opens (the app gone since, or the gallery's every-app pretence), a quiet line under it names the app, until the
/// phone comes back to Life (he may have installed it meanwhile).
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

    private var missing: String { "\(open.appName) isn’t on this phone" }

    /// Opens the link, else its app's root; false when neither opens.
    static func opens(_ open: ChatOpen) async -> Bool {
        let app = UIApplication.shared
        if await app.open(open.url, options: open.isUniversal ? [.universalLinksOnly: true] : [:]) { return true }
        guard let fallback = open.fallback else { return false }
        return await app.open(fallback)
    }

    private func openChat() {
        Task {
            isMissing = !(await Self.opens(open))
            if isMissing { AccessibilityNotification.Announcement(missing).post() }
        }
    }

}
