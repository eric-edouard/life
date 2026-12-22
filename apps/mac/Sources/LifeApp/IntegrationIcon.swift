import AppKit
import Foundation
import LifeAppWire
import LifeWire
import SwiftUI

extension Integration {
    /// Bundled local app-style marks (`assets/marks/networks/<name>.png`) for messaging networks, Google, and cloud storage.
    internal static let bundledMarks: Set<String> = [
        "whatsapp", "telegram", "line", "instagram", "messenger", "linkedin",
        "google", "google-drive", "onedrive", "icloud",
    ]

    @MainActor private static var bundledCache: [String: NSImage] = [:]

    /// Resolves the local marks directory: packaged `Contents/Resources/life/assets/marks/networks`, with a DEBUG repo
    /// fallback for SwiftPM tests outside a built `.app` bundle.
    internal static var bundledMarksDirectory: URL {
        let packaged = Helper.resources.appending(path: "assets/marks/networks")
        if FileManager.default.fileExists(atPath: packaged.path) {
            return packaged
        }
        #if DEBUG
            let dev = URL(filePath: #filePath)
                .deletingLastPathComponent()
                .appending(path: "../../../../assets/marks/networks")
                .standardized
            if FileManager.default.fileExists(atPath: dev.path) {
                return dev
            }
        #endif
        return packaged
    }

    /// Maps a discovered cloud backup folder's display name to its bundled local brand mark.
    internal static func cloudFolderIconName(for folderName: String) -> String? {
        let lower = folderName.lowercased()
        if lower.contains("icloud") { return "icloud" }
        if lower.contains("onedrive") { return "onedrive" }
        if lower.contains("google") { return "google-drive" }
        return nil
    }

    /// Where each icon's app lives on a Mac, when it is installed at all.
    private static let appPaths: [String: String] = [
        "imessage": "/System/Applications/Messages.app",
        "mail": "/System/Applications/Mail.app",
        "notes": "/System/Applications/Notes.app",
        "photos": "/System/Applications/Photos.app",
        "phone": "/System/Applications/FaceTime.app",
        "screen": "/System/Applications/System Settings.app",
        "telegram": "/Applications/Telegram.app",
        "line": "/Applications/LINE.app",
        "messenger": "/Applications/Messenger.app",
        "claude": "/Applications/Claude.app",
    ]

    /// The app's own icon while this Mac has that app, else a bundled local mark when shipped with Life, else a
    /// rounded square with the name's first letter: an integration wears what he knows it by.
    @MainActor
    @ViewBuilder
    internal static func icon(_ name: String, size: CGFloat) -> some View {
        if let image = iconImage(
            for: name, appPath: nil, bundledDirectory: bundledMarksDirectory
        ) {
            Image(nsImage: image)
                .resizable()
                .scaledToFit()
                .frame(width: size, height: size)
                .accessibilityHidden(true)
        } else {
            RoundedRectangle(cornerRadius: size * Brand.iconRadiusRatio)
                .fill(Brand.tint)
                .frame(width: size, height: size)
                .overlay {
                    Text(name.prefix(1).uppercased()).font(Brand.sans(size * Brand.iconLetterRatio, Brand.Weight.bold))
                        .foregroundStyle(
                            Brand.fg)
                }
                .accessibilityHidden(true)
        }
    }

    /// Resolves an integration's local icon: the installed Mac app when present, else the bundled network mark shipped
    /// under `Contents/Resources/life/assets/marks/networks/`.
    @MainActor
    internal static func iconImage(for name: String, appPath: String?, bundledDirectory: URL) -> NSImage? {
        let resolvedAppPath: String? = appPath ?? appPaths[name]
        if let resolvedAppPath, FileManager.default.fileExists(atPath: resolvedAppPath) {
            return NSWorkspace.shared.icon(forFile: resolvedAppPath)
        }
        guard bundledMarks.contains(name) else { return nil }
        let fileURL: URL = bundledDirectory.appending(path: "\(name).png")
        if let cached = bundledCache[fileURL.path] {
            return cached
        }
        guard FileManager.default.fileExists(atPath: fileURL.path), let image = NSImage(contentsOf: fileURL) else {
            return nil
        }
        bundledCache[fileURL.path] = image
        return image
    }
}
