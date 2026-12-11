import AppKit
import LifeAppWire
import LifeWire
import SwiftUI

extension Integration {
    /// The app's own icon while this Mac has that app, else a rounded square with the name's first letter: an integration
    /// wears what he knows it by.
    @ViewBuilder
    static func icon(_ name: String, size: CGFloat) -> some View {
        if let path = appPaths[name], FileManager.default.fileExists(atPath: path) {
            Image(nsImage: NSWorkspace.shared.icon(forFile: path))
                .resizable()
                .frame(width: size, height: size)
        } else {
            RoundedRectangle(cornerRadius: size * Brand.iconRadiusRatio)
                .fill(Brand.tint)
                .frame(width: size, height: size)
                .overlay {
                    Text(name.prefix(1).uppercased()).font(Brand.sans(size * Brand.iconLetterRatio, Brand.Weight.bold))
                        .foregroundStyle(
                            Brand.fg)
                }
        }
    }

    /// Where each icon's app lives on a Mac, when it is installed at all.
    private static let appPaths = [
        "imessage": "/System/Applications/Messages.app",
        "mail": "/System/Applications/Mail.app",
        "notes": "/System/Applications/Notes.app",
        "photos": "/System/Applications/Photos.app",
        "phone": "/System/Applications/FaceTime.app",
        "screen": "/System/Applications/System Settings.app",
        "whatsapp": "/Applications/WhatsApp.app",
        "telegram": "/Applications/Telegram.app",
        "line": "/Applications/LINE.app",
        "messenger": "/Applications/Messenger.app",
        "claude": "/Applications/Claude.app",
    ]
}
