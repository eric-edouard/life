import AppKit
import CoreImage.CIFilterBuiltins
import LifeAppWire
import LifeAppCore
import SwiftUI

/// A flow's lines (the design's `.steps`): a numbered circle per line, ticked once it ran, ink while it runs, the flag when
/// it failed with its why and the one fix offered.
/// His browsers: the default one opens a sign-in or a payment, where his passwords are; Safari and Chrome, when installed
/// and not the default, are offered for the same page.
enum Browser {
    static func open(_ page: URL) { NSWorkspace.shared.open(page) }

    /// Safari and Chrome as this Mac has them, without the one that opens pages already.
    static func others(for page: URL) -> [(name: String, app: URL)] {
        let usual = NSWorkspace.shared.urlForApplication(toOpen: page)?.standardizedFileURL
        return [("Safari", "com.apple.Safari"), ("Chrome", "com.google.Chrome")].compactMap { name, id in
            guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id),
                app.standardizedFileURL != usual
            else { return nil }
            return (name, app)
        }
    }

    static func open(_ page: URL, in app: URL) {
        NSWorkspace.shared.open([page], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration())
    }
}

/// "Opened in your browser.", and a small link per other browser for the same page.
struct OpenedInBrowser: View {
    let page: URL

    var body: some View {
        HStack(spacing: Brand.Spacing.s12) {
            Text("Opened in your browser.").foregroundStyle(Brand.muted)
            ForEach(Browser.others(for: page), id: \.name) { other in
                Button("Open in \(other.name) instead") { Browser.open(page, in: other.app) }
                    .buttonStyle(.plain)
                    .underline()
                    .foregroundStyle(Brand.fg)
            }
        }
        .font(Brand.sans(Brand.TextSize.heading))
    }
}
