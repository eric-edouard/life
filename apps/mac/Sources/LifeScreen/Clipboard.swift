import AppKit
import Foundation
import ScreenRules

/// Reads and writes macOS' general pasteboard without ever logging its contents.
@MainActor enum Clipboard {
    private static let imageTypes: [NSPasteboard.PasteboardType] = [.png, .tiff, .pdf]

    static var changeCount: Int { NSPasteboard.general.changeCount }

    static func read() -> ScreenClipboard.Read {
        let board = NSPasteboard.general
        let text = board.string(forType: .string)
        let hasImage = board.availableType(from: imageTypes) != nil
        return ScreenClipboard.read(text: text, hasImage: hasImage)
    }

    static func preview() -> ScreenClipboard.Preview { read().summary }

    /// Reads up to `maxBytes + 1` bytes from stdin so an oversized payload fails fast without unbounded buffering.
    static func writeFromStdin() -> Int32 {
        let limit = ScreenClipboard.maxBytes + 1
        var data = Data()
        let stdin = FileHandle.standardInput
        while data.count < limit {
            let chunk = stdin.readData(ofLength: limit - data.count)
            if chunk.isEmpty { break }
            data.append(chunk)
        }
        guard let text = ScreenClipboard.validateWrite(data) else { return 2 }
        let board = NSPasteboard.general
        board.clearContents()
        return board.setString(text, forType: .string) ? 0 : 1
    }
}
