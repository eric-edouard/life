import Foundation
import UniformTypeIdentifiers

/// How `FilePage` renders a downloaded attachment once its bytes are on the phone.
public enum AttachmentKind: Equatable, Sendable {
    /// Static image decoded upright and shown in `ZoomablePhoto` (pinch/double-tap zoom).
    case image
    /// Video played with native `AVPlayerViewController` transport controls.
    case video
    /// Untrusted HTML rendered in an isolated `WKWebView` via `ArtifactPreviewWebKit` (no scripts, no network, no bridge).
    case html
    /// Any other file (PDF, Office docs, animated GIF, audio, plain text) handled by `QuickLookView`.
    case document

    /// Classifies an attachment from its filename extension and leading bytes.
    /// HTML is detected by extension or byte signature so untrusted HTML never falls through to Quick Look.
    public static func classify(url: URL, headerBytes: Data = Data()) -> AttachmentKind {
        let ext = url.pathExtension.lowercased()
        if looksLikeHTML(headerBytes) || ["html", "htm", "xhtml"].contains(ext) {
            return .html
        }
        if let type = UTType(filenameExtension: ext) {
            if type.conforms(to: .html) {
                return .html
            }
            if type.conforms(to: .movie) || type.conforms(to: .video) {
                return .video
            }
            if type.conforms(to: .gif) {
                return .document
            }
            if type.conforms(to: .image) {
                return .image
            }
        }
        if let sniffed = PageTempFiles.fileExtension(of: headerBytes) {
            switch sniffed {
            case "html":
                return .html
            case "mp4", "mov":
                return .video
            case "gif":
                return ext.isEmpty ? .image : .document
            case "jpg", "png", "webp", "heic", "avif":
                return .image
            default:
                return .document
            }
        }
        return .document
    }

    /// Reads up to 64 leading bytes of `url` for content sniffing. Returns empty data if unreadable.
    public static func headerBytes(of url: URL) -> Data {
        do {
            let handle = try FileHandle(forReadingFrom: url)
            defer {
                do {
                    try handle.close()
                } catch {
                    // Best-effort close on a read-only handle.
                }
            }
            return try handle.read(upToCount: 64) ?? Data()
        } catch {
            return Data()
        }
    }

    /// True when `data` begins (after optional UTF-8 BOM and ASCII whitespace) with `<!doctype html` or `<html`.
    static func looksLikeHTML(_ data: Data) -> Bool {
        var slice = data[...]
        if slice.starts(with: [0xEF, 0xBB, 0xBF]) {
            slice = slice.dropFirst(3)
        }
        while let first = slice.first, first == 0x20 || first == 0x09 || first == 0x0A || first == 0x0D || first == 0x0C
        {
            slice = slice.dropFirst()
        }
        guard let prefix = String(bytes: slice.prefix(16), encoding: .utf8)?.lowercased() else { return false }
        return prefix.hasPrefix("<!doctype html") || prefix.hasPrefix("<html")
    }
}

/// Safe isolated HTML attachment preparation, reusing `ArtifactPreviewWebKit` with scripts disabled,
/// fail-closed network blocking, zero privileged bridges and an explicit payload size ceiling.
public enum AttachmentHTMLPreview {
    /// 10 MB ceiling to prevent large untrusted HTML attachments from exhausting phone memory.
    public static let maxBytes = 10 * 1024 * 1024

    /// Minimal sandboxed outer shell loading the in-memory attachment bytes at `life-preview://local/content`.
    public static let outerHTML = """
        <!doctype html>
        <html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <style>html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0;background:transparent}</style>
        </head><body><iframe sandbox="" referrerpolicy="no-referrer" src="life-preview://local/content"></iframe></body></html>
        """

    public enum LoadResult: Equatable, Sendable {
        case ready(Data)
        case tooLarge
        case unreadable
    }

    /// Reads a local HTML attachment into memory only if it is a non-empty regular file within `maxBytes`.
    public static func read(at url: URL, maxBytes: Int = maxBytes) -> LoadResult {
        let values: URLResourceValues
        do {
            values = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        } catch {
            return .unreadable
        }
        guard values.isRegularFile == true, let fileSize = values.fileSize, fileSize > 0 else {
            return .unreadable
        }
        guard fileSize <= maxBytes else { return .tooLarge }
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch {
            return .unreadable
        }
        guard !data.isEmpty else { return .unreadable }
        guard data.count <= maxBytes else { return .tooLarge }
        return .ready(data)
    }
}

/// Pure paging state shared by V5's `FilePage` and V2's owner-request image gallery.
public struct AttachmentPager: Equatable, Sendable {
    public let count: Int
    public private(set) var index: Int

    public init(count: Int, initialIndex: Int = 0) {
        self.count = max(count, 0)
        self.index = Self.clamp(initialIndex, count: self.count)
    }

    public var isPaged: Bool { count > 1 }
    public var canGoPrevious: Bool { index > 0 }
    public var canGoNext: Bool { index + 1 < count }

    /// Short position label (e.g. `"2 of 5"`) when more than one attachment is present; `nil` for a single item.
    public var positionLabel: String? {
        guard isPaged else { return nil }
        return "\(index + 1) of \(count)"
    }

    public mutating func select(_ next: Int) {
        index = Self.clamp(next, count: count)
    }

    public mutating func step(_ delta: Int) {
        select(index + delta)
    }

    public func clamped(_ candidate: Int) -> Int {
        Self.clamp(candidate, count: count)
    }

    private static func clamp(_ value: Int, count: Int) -> Int {
        guard count > 0 else { return 0 }
        return min(max(value, 0), count - 1)
    }
}
