import Foundation

/// Clipboard rules shared between `life-screen` and its tests: 64 KB UTF-8 cap, single-line previews, and typed results.
/// Never logs clipboard contents.
public enum ScreenClipboard {
    public static let maxBytes = 64 * 1024
    public static let maxPreviewChars = 48

    public enum Kind: String, Codable, Equatable, Sendable {
        case empty, image, text
        case tooLarge = "too-large"
    }

    /// Lightweight summary sent in stream frames (kind 8); never carries the full clipboard.
    public struct Preview: Codable, Equatable, Sendable {
        public let kind: Kind
        public let preview: String?

        public init(kind: Kind, preview: String? = nil) {
            self.kind = kind
            self.preview = preview
        }
    }

    /// Full response of `life-screen clipboard-read`.
    public struct Read: Codable, Equatable, Sendable {
        public let kind: Kind
        public let preview: String?
        public let text: String?

        public init(kind: Kind, preview: String? = nil, text: String? = nil) {
            self.kind = kind
            self.preview = preview
            self.text = text
        }

        public var summary: Preview { Preview(kind: kind, preview: preview) }
    }

    /// Collapses whitespace into single spaces and truncates to `maxChars` characters for a single-line menu header.
    public static func preview(of text: String, maxChars: Int = maxPreviewChars) -> String {
        let collapsed = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard collapsed.count > maxChars else { return collapsed }
        return String(collapsed.prefix(maxChars)) + "…"
    }

    /// Classifies raw clipboard contents under the 64 KB UTF-8 cap.
    public static func read(text: String?, hasImage: Bool) -> Read {
        if let text, !text.isEmpty {
            if text.utf8.count > maxBytes {
                return Read(kind: .tooLarge)
            }
            return Read(kind: .text, preview: preview(of: text), text: text)
        }
        if hasImage {
            return Read(kind: .image)
        }
        return Read(kind: .empty)
    }

    /// Validates UTF-8 clipboard input for `life-screen clipboard-write`; nil when empty, invalid UTF-8, or over 64 KB.
    public static func validateWrite(_ data: Data) -> String? {
        guard !data.isEmpty, data.count <= maxBytes, let text = String(data: data, encoding: .utf8), !text.isEmpty
        else { return nil }
        return text
    }
}
