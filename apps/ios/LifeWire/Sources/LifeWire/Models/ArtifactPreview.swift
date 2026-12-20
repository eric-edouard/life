import Foundation
import Wire

/// A private artifact revision reference (`artifact:<art_16hex>/<rev_16hex>`).
public struct ArtifactRef: Equatable, Hashable, Sendable {
    public let artifactId: String
    public let revisionId: String

    public var rawValue: String { "artifact:\(artifactId)/\(revisionId)" }

    public init?(parsing raw: String) {
        let bare: Substring = raw.hasPrefix("life:") ? raw.dropFirst(5) : Substring(raw)
        guard bare.hasPrefix("artifact:") else { return nil }
        let rest = bare.dropFirst("artifact:".count)
        let parts = rest.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 2 else { return nil }
        let art = String(parts[0])
        let rev = String(parts[1])
        guard Self.matches(art, prefix: "art_"), Self.matches(rev, prefix: "rev_") else { return nil }
        self.artifactId = art
        self.revisionId = rev
    }

    private static func matches(_ value: String, prefix: String) -> Bool {
        guard value.hasPrefix(prefix) else { return false }
        let hex = value.dropFirst(prefix.count)
        return hex.count == 16 && hex.allSatisfy { "0123456789abcdef".contains($0) }
    }
}

/// Verified immutable artifact revision metadata delivered over the paired channel.
public struct ArtifactPreviewManifest: Decodable, Equatable, Sendable {
    public let artifactId: String
    public let revisionId: String
    public let title: String
    public let format: String
    public let digest: String
    public let wrapperDigest: String
    public let documentDigest: String
    public let bytes: Int
    public let warnings: [String]
}

/// Envelope returned by `GET /artifacts/<id>/revisions/<rev>/manifest`.
public struct ArtifactPreviewManifestEnvelope: Decodable, Equatable, Sendable {
    public let manifest: ArtifactPreviewManifest
}

/// Verified private artifact snapshot ready for isolated offline rendering on the phone.
public struct ArtifactPreviewPayload: Equatable, Sendable {
    public let manifest: ArtifactPreviewManifest
    public let wrapperHTML: String
    public let verifiedDigest: String

    public init(manifest: ArtifactPreviewManifest, wrapperHTML: String, verifiedDigest: String) {
        self.manifest = manifest
        self.wrapperHTML = wrapperHTML
        self.verifiedDigest = verifiedDigest
    }
}

/// Private in-memory URL scheme used to load the sandboxed inner artifact document in `WKWebView`
/// without `about:srcdoc` (which stays blank when `allowsContentJavaScript` is `false`) and without any local server.
public enum ArtifactPreviewScheme {
    public static let scheme = "life-preview"
    public static let contentURLString = "life-preview://local/content"
}

/// Verified in-memory outer wrapper and inner document bytes prepared from an `ArtifactPreviewPayload`.
/// Replaces only the iframe's `srcdoc` attribute with `life-preview://local/content`, leaving the original verified
/// `ArtifactPreviewPayload` untouched.
public struct PreparedArtifactPreview: Equatable, Sendable {
    public let outerHTML: String
    public let documentData: Data
    public let sandboxAllowsScripts: Bool

    public init(outerHTML: String, documentData: Data, sandboxAllowsScripts: Bool) {
        self.outerHTML = outerHTML
        self.documentData = documentData
        self.sandboxAllowsScripts = sandboxAllowsScripts
    }
}

/// Fail-closed navigation policy for isolated artifact preview WebViews: `about:blank` in the main frame and
/// `life-preview://local/content` in the sandboxed subframe only; zero external jumps and zero un-sandboxed main-frame
/// loads of inner artifact bytes.
public enum ArtifactNavigationPolicy {
    public static func isAllowed(_ url: URL, isMainFrame: Bool) -> Bool {
        if isMainFrame {
            return url.absoluteString == "about:blank"
        }
        return url.absoluteString == ArtifactPreviewScheme.contentURLString
    }
}

/// Fail-closed WebKit content rule list installed before any artifact HTML loads on the phone.
/// Blocks every subresource load by default (`.*`) and permits only `about:blank` and `life-preview://local/content`
/// documents plus explicit inline base64 `data:image/*` image loads — independently of HTTP headers or host storage.
public enum ArtifactContentBlocking {
    public static let identifier = "life.artifact.preview.block-all-network.v2"

    public static let rulesJSON = """
        [
          {
            "trigger": { "url-filter": ".*" },
            "action": { "type": "block" }
          },
          {
            "trigger": { "url-filter": "^about:blank$", "resource-type": ["document"] },
            "action": { "type": "ignore-previous-rules" }
          },
          {
            "trigger": { "url-filter": "^life-preview://local/content$", "resource-type": ["document"] },
            "action": { "type": "ignore-previous-rules" }
          },
          {
            "trigger": { "url-filter": "^data:image/png;base64,", "resource-type": ["image"] },
            "action": { "type": "ignore-previous-rules" }
          },
          {
            "trigger": { "url-filter": "^data:image/jpeg;base64,", "resource-type": ["image"] },
            "action": { "type": "ignore-previous-rules" }
          },
          {
            "trigger": { "url-filter": "^data:image/webp;base64,", "resource-type": ["image"] },
            "action": { "type": "ignore-previous-rules" }
          },
          {
            "trigger": { "url-filter": "^data:image/gif;base64,", "resource-type": ["image"] },
            "action": { "type": "ignore-previous-rules" }
          },
          {
            "trigger": { "url-filter": "^data:image/svg\\\\+xml;base64,", "resource-type": ["image"] },
            "action": { "type": "ignore-previous-rules" }
          }
        ]
        """
}

/// Independent phone-side structural guard and `srcdoc` extractor run on `wrapperHTML` before rendering, defending
/// against host-side tampering where a same-user process edits both `wrapper.html` and `manifest.json` with matching
/// digests.
public enum ArtifactPreviewSecurity {
    private struct ParsedIframe {
        let srcdocAttrRange: Range<String.Index>
        let srcdocRawValue: Substring
        let sandboxAllowsScripts: Bool
    }

    private struct ParsedAttribute {
        let name: String
        let attrRange: Range<String.Index>
        let rawValue: Substring
    }

    private struct ScannedAttributes {
        let tagCloseEnd: String.Index
        let sandboxValue: String
        let srcdocAttrRange: Range<String.Index>
        let srcdocRawValue: Substring
    }

    private static let allowedSandboxTokens: Set<String> = ["allow-scripts"]

    public static func isSafeWrapperHTML(_ html: String) -> Bool {
        parseIframe(in: html) != nil
    }

    /// Validates `wrapperHTML`, extracts and decodes its host-escaped `srcdoc`, verifies the decoded inner document
    /// SHA-256 against `expectedDocumentDigest`, and returns an outer shell whose iframe points at
    /// `life-preview://local/content`.
    public static func prepare(wrapperHTML: String, expectedDocumentDigest: String) -> PreparedArtifactPreview? {
        guard let parsed = parseIframe(in: wrapperHTML) else { return nil }
        let decodedDocument = decodeHostEscapedHTML(parsed.srcdocRawValue)
        let documentData = Data(decodedDocument.utf8)
        guard !documentData.isEmpty, sha256Hex(documentData) == expectedDocumentDigest else {
            return nil
        }
        var outerHTML = wrapperHTML
        outerHTML.replaceSubrange(
            parsed.srcdocAttrRange,
            with: "src=\"\(ArtifactPreviewScheme.contentURLString)\""
        )
        return PreparedArtifactPreview(
            outerHTML: outerHTML,
            documentData: documentData,
            sandboxAllowsScripts: parsed.sandboxAllowsScripts
        )
    }

    /// Prepares an in-memory preview from a verified `ArtifactPreviewPayload` without modifying the payload itself.
    public static func prepare(_ payload: ArtifactPreviewPayload) -> PreparedArtifactPreview? {
        guard
            let prepared = prepare(
                wrapperHTML: payload.wrapperHTML,
                expectedDocumentDigest: payload.manifest.documentDigest
            )
        else {
            return nil
        }
        if payload.manifest.format == "markdown", prepared.sandboxAllowsScripts {
            return nil
        }
        return prepared
    }

    /// Reverses only the host's 5-character HTML escape (`&`, `<`, `>`, `"`, `'`), decoding `&amp;` last so
    /// already-escaped entities inside the inner document (such as `&#39;` in CSP) round-trip byte-for-byte.
    public static func decodeHostEscapedHTML(_ raw: Substring) -> String {
        String(raw)
            .replacingOccurrences(of: "&quot;", with: "\"")
            .replacingOccurrences(of: "&#39;", with: "'")
            .replacingOccurrences(of: "&lt;", with: "<")
            .replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&amp;", with: "&")
    }

    private static func parseIframe(in html: String) -> ParsedIframe? {
        guard let iframeRange = html.range(of: "<iframe", options: .caseInsensitive),
            iframeRange.upperBound < html.endIndex,
            isASCIIWhitespace(html[iframeRange.upperBound])
        else {
            return nil
        }

        guard let scan = scanIframeAttributes(in: html, from: iframeRange.upperBound) else {
            return nil
        }

        let outerShell = String(html[..<iframeRange.lowerBound]) + String(html[scan.tagCloseEnd...])
        guard outerShell.range(of: "<script", options: .caseInsensitive) == nil,
            outerShell.range(of: "<iframe", options: .caseInsensitive) == nil
        else {
            return nil
        }

        let rawTokens = scan.sandboxValue
            .lowercased()
            .split(whereSeparator: \.isWhitespace)
            .map(String.init)
        guard rawTokens.allSatisfy({ allowedSandboxTokens.contains($0) }) else {
            return nil
        }
        return ParsedIframe(
            srcdocAttrRange: scan.srcdocAttrRange,
            srcdocRawValue: scan.srcdocRawValue,
            sandboxAllowsScripts: rawTokens.contains("allow-scripts")
        )
    }

    private static func scanIframeAttributes(in html: String, from start: String.Index) -> ScannedAttributes? {
        var index = start
        var seenNames: Set<String> = []
        var sandboxValue: String?
        var srcdocAttrRange: Range<String.Index>?
        var srcdocRawValue: Substring?

        while index < html.endIndex {
            skipASCIIWhitespace(in: html, index: &index)
            guard index < html.endIndex else { return nil }
            if html[index] == ">" {
                guard let sandboxValue, let srcdocAttrRange, let srcdocRawValue, !srcdocRawValue.isEmpty else {
                    return nil
                }
                return ScannedAttributes(
                    tagCloseEnd: html.index(after: index),
                    sandboxValue: sandboxValue,
                    srcdocAttrRange: srcdocAttrRange,
                    srcdocRawValue: srcdocRawValue
                )
            }
            guard let attr = parseNextAttribute(in: html, index: &index),
                seenNames.insert(attr.name).inserted,
                attr.name != "src",
                !attr.name.hasPrefix("on")
            else {
                return nil
            }
            if attr.name == "sandbox" {
                sandboxValue = String(attr.rawValue)
            } else if attr.name == "srcdoc" {
                srcdocAttrRange = attr.attrRange
                srcdocRawValue = attr.rawValue
            }
        }
        return nil
    }

    private static func parseNextAttribute(in html: String, index: inout String.Index) -> ParsedAttribute? {
        let attrStart = index
        while index < html.endIndex, isAttributeNameChar(html[index]) {
            index = html.index(after: index)
        }
        guard index > attrStart else { return nil }
        let name = html[attrStart..<index].lowercased()

        skipASCIIWhitespace(in: html, index: &index)
        guard index < html.endIndex, html[index] == "=" else { return nil }
        index = html.index(after: index)
        skipASCIIWhitespace(in: html, index: &index)
        guard index < html.endIndex, html[index] == "\"" else { return nil }
        index = html.index(after: index)

        let valueStart = index
        while index < html.endIndex, html[index] != "\"" {
            index = html.index(after: index)
        }
        guard index < html.endIndex else { return nil }
        let valueEnd = index
        index = html.index(after: index)
        let attrEnd = index

        guard index < html.endIndex, isASCIIWhitespace(html[index]) || html[index] == ">" else {
            return nil
        }
        return ParsedAttribute(name: name, attrRange: attrStart..<attrEnd, rawValue: html[valueStart..<valueEnd])
    }

    private static func skipASCIIWhitespace(in text: String, index: inout String.Index) {
        while index < text.endIndex, isASCIIWhitespace(text[index]) {
            index = text.index(after: index)
        }
    }

    private static func isASCIIWhitespace(_ char: Character) -> Bool {
        char == " " || char == "\t" || char == "\n" || char == "\r" || char == "\u{0C}"
    }

    private static func isAttributeNameChar(_ char: Character) -> Bool {
        guard let ascii = char.asciiValue else { return false }
        let isLower = ascii >= 97 && ascii <= 122
        let isUpper = ascii >= 65 && ascii <= 90
        let isDigit = ascii >= 48 && ascii <= 57
        return isLower || isUpper || isDigit || ascii == 45 || ascii == 95
    }
}
