import Foundation
import LifeWire

/// One kind of notification he can reword: its name and its usual words, with made-up content where Life fills it in.
public struct WordingKind: Identifiable, Equatable, Sendable {
    /// One part of a notification he can write, by its name in the setting.
    public enum Part: String, Sendable {
        case title
        case text = "body"
    }

    /// Stands for the usual words inside his own.
    public static let original: String = "{original}"
    /// What Life takes of one part, in the UTF-16 units it counts.
    public static let longest: Int = 240

    private static let usual: [String: (name: String, title: String, text: String?)] = [
        "answer": ("Answer ready", "Life", "Your train leaves at 14:10"),
        "calendar": ("Appointment", "Soon", "Dentist at 15:00"),
        "exactAlert": ("Reminder at a set time", "Reminder", "Take the bread out"),
        "failure": ("Something failed", "Life", "That didn’t work. Open Life to try again"),
        "heard": ("“Hey Life” heard you", "Life", "Working on it"),
        "requestPreviewUnavailable": ("Request without a preview", "Life", "Something needs your answer"),
        "voiceWaiting": ("Recordings waiting", "Pendant", "Open Life to upload your recordings"),
        "draftReady": ("Draft ready", "A reply is ready", nil),
    ]

    public let id: String
    public let name: String
    public let usualTitle: String?
    public let usualText: String?
    /// Life takes a text for it, not only a title.
    public let hasText: Bool

    /// The kinds Life takes, in its order; one this app doesn't know keeps Life's name for it.
    public static func all(in setting: Setting?) -> [Self] {
        guard case .object(let fields) = setting?.editor else { return [] }
        return fields.map { field in
            let parts: [String] = if case .object(let parts) = field.editor { parts.map(\.key) } else { [] }
            let usual = Self.usual[field.key]
            return Self(
                id: field.key, name: usual?.name ?? field.label, usualTitle: usual?.title, usualText: usual?.text,
                hasText: parts.contains(Part.text.rawValue))
        }
    }

    private static func trimmed(_ words: String) -> String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

    public static func isTooLong(_ words: String) -> Bool { trimmed(words).utf16.count > longest }

    /// This part's usual words; nil for a kind this app doesn't know.
    public func usual(_ part: Part) -> String? { part == .title ? usualTitle : usualText }

    /// His own words for one part of it, as he wrote them.
    public func own(_ part: Part, in value: SettingValue?) -> String {
        guard case .record(let kinds) = value, case .record(let parts) = kinds[id] else { return "" }
        return parts[part.rawValue]?.text ?? ""
    }

    public func hasOwn(in value: SettingValue?) -> Bool {
        !own(.title, in: value).isEmpty || !own(.text, in: value).isEmpty
    }

    /// One part as the notification shows it: the usual words where he wrote none, or where he asked for them.
    public func shown(_ part: Part, in value: SettingValue?) -> String? {
        if part == .text, !hasText { return nil }
        let said = Self.trimmed(own(part, in: value))
        return said.isEmpty ? usual(part) : said.replacingOccurrences(of: Self.original, with: usual(part) ?? "")
    }

    /// What Life keeps for this kind: only the parts he wrote, nil when both are the usual ones. The usual words typed
    /// out are the usual ones too: kept as his, every appointment would say the example's dentist.
    public func value(title: String, text: String) -> SettingValue? {
        let written: [(Part, String)] = hasText ? [(.title, title), (.text, text)] : [(.title, title)]
        var parts: [String: SettingValue] = [:]
        for (part, words) in written {
            let said = Self.trimmed(words)
            if !said.isEmpty, said != usual(part), said != Self.original { parts[part.rawValue] = .string(said) }
        }
        return parts.isEmpty ? nil : .record(parts)
    }
}
