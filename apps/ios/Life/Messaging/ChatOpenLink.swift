import LifeReadState
import LifeWire
import LifeUI
import SwiftUI
import UIKit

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
                            Task {
                                isMissing = !(await Self.opens(open))
                                if isMissing { AccessibilityNotification.Announcement(missing).post() }
                            }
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
}
