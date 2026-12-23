import AppKit
import LifeWire
import SwiftUI

/// A node's icon by the name the host gives it: a symbol for Life's own parts, a service's own mark in the ink colour, or
/// the icon its app wears on this Mac.
struct OverviewIcon: View {
    private static let symbols = [
        "waveform": "waveform", "heart": "heart.fill", "memory": "square.stack.3d.up", "agents": "sparkles",
        "iphone": "iphone", "brain": "brain", "drive": "externaldrive",
        "computer": "macbook",
    ]
    @MainActor private static var marks: [String: NSImage] = [:]

    let name: String
    let size: CGFloat

    var body: some View {
        if let symbol = Self.symbols[name] {
            Image(systemName: symbol)
                .accessibilityHidden(true)
        } else if let mark = Self.mark(name) {
            Image(nsImage: mark).renderingMode(.template).resizable().scaledToFit().frame(width: size, height: size)
                .accessibilityHidden(true)
        } else {
            Integration.icon(name, size: size)
        }
    }

    /// Whether Life draws this one itself, as a symbol or a mark.
    static func isDrawn(_ name: String) -> Bool { symbols[name] != nil || mark(name) != nil }

    /// The marks drawn in one colour; Claude's only while its app isn't on this Mac.
    private static func mark(_ name: String) -> NSImage? {
        if let known = marks[name] { return known }
        let networks = Integration.bundledMarksDirectory
        let image: NSImage? =
            switch name {
            case "gmail", "github": NSImage(contentsOf: networks.appending(path: "\(name).svg"))
            case "chatgpt": ProviderMark.image(named: "openai")
            case "claude" where Integration.iconImage(for: name, appPath: nil, bundledDirectory: networks) == nil:
                ProviderMark.image(named: "claude")
            default: nil
            }
        marks[name] = image
        return image
    }
}
