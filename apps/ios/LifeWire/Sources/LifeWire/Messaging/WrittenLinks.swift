import Foundation

/// What a chat's words hold that a tap can use, written out rather than linked: web and mail addresses, phone numbers
/// and street addresses. The system's detector finds them; it reads street addresses in few languages, so Life sends
/// the others with the message (glossary, "message address").
public enum WrittenLinks {
    public struct Found: Equatable, Sendable {
        public let range: Range<String.Index>
        public let url: URL
    }

    private static func detector(_ kinds: NSTextCheckingResult.CheckingType) -> NSDataDetector? {
        try? NSDataDetector(types: kinds.rawValue)
    }
    private static let links = detector(.link)
    /// Five times slower: only for words with the digits of a postcode or a phone number.
    private static let everything = detector([.link, .address, .phoneNumber])
    private static let leastDigits = 5

    /// Every one in `text`, in order and never overlapping; none inside `skipping` (links already made, code).
    public static func found(
        in text: String, addresses: [String] = [], skipping: [Range<String.Index>] = []
    ) -> [Found] {
        let digits = text.unicodeScalars.count { $0.properties.numericType == .decimal }
        let detector: NSDataDetector? =
            if digits >= leastDigits {
                everything
            } else if text.contains(".") || text.contains("://") || text.contains("@") {
                links
            } else { nil }
        guard detector != nil || !addresses.isEmpty else { return [] }
        var all: [Found] = []
        for address in addresses where !address.isEmpty {
            guard let url = MapsApp.link(toAddress: address) else { continue }
            var from = text.startIndex
            while let range = text.range(of: address, options: .literal, range: from..<text.endIndex) {
                all.append(Found(range: range, url: url))
                from = range.upperBound
            }
        }
        for match in detector?.matches(in: text, range: NSRange(text.startIndex..., in: text)) ?? [] {
            guard let range = Range(match.range, in: text) else { continue }
            let url: URL? =
                switch match.resultType {
                case .address: MapsApp.link(toAddress: String(text[range]))
                case .phoneNumber: phoneURL(String(text[range]))
                default: match.url
                }
            if let url { all.append(Found(range: range, url: url)) }
        }
        var kept: [Found] = []
        // The first to begin, and of those the longest: an address keeps its town, whoever found it.
        for next in all.sorted(by: {
            ($0.range.lowerBound, $1.range.upperBound) < ($1.range.lowerBound, $0.range.upperBound)
        }) where kept.last.map({ $0.range.upperBound <= next.range.lowerBound }) ?? true {
            if !skipping.contains(where: { $0.overlaps(next.range) }) { kept.append(next) }
        }
        return kept
    }

    /// A number someone would call. The detector also takes order numbers, account numbers and dates: a phone number
    /// begins with + or 0, or is written as an American one.
    static func phoneURL(_ words: String) -> URL? {
        let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
        let digits = trimmed.filter { $0.isASCII && $0.isNumber }
        guard (8...15).contains(digits.count), !trimmed.contains(where: \.isLetter),
            trimmed.wholeMatch(of: /\d{1,2}[-.\/ ]\d{1,2}[-.\/ ]\d{2,4}/) == nil,
            trimmed.hasPrefix("+") || digits.hasPrefix("0")
                || trimmed.wholeMatch(of: /\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}/) != nil
        else { return nil }
        return URL(string: "tel:\(trimmed.hasPrefix("+") ? "+" : "")\(digits)")
    }
}

extension MapsApp {
    /// Tells an address written in words, which asks for a maps app, from a maps link someone sent, which opens as it is.
    private static let writtenAddress = "written-address"

    /// An address written in words, as a link. Where nothing asks which app, it opens in Apple Maps.
    public static func link(toAddress address: String) -> URL? {
        let line = address.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
            .joined(separator: ", ")
        guard let url = MapsApp.apple.url(for: .init(address: "", name: line)),
            var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { return nil }
        parts.fragment = writtenAddress
        return parts.url
    }

    /// The address `link(toAddress:)` was made of; nil for any other link.
    public static func address(in url: URL) -> String? {
        guard url.fragment() == writtenAddress, url.host() == "maps.apple.com" else { return nil }
        return URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "q" }?.value
    }
}
