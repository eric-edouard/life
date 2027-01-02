import Foundation

/// Only the paired phone expands templates, after choosing the current preview or the generic fallback.
public struct NotificationWording: Codable, Sendable {
    private struct Cache: Codable {
        let origin: URL
        let client: String
        let fields: [String: NotificationWording]
    }

    private static let cacheKey: String = "notificationWording"

    private let title: String?
    private let body: String?

    public static func save(_ value: SettingValue?, origin: URL, client: String, defaults: UserDefaults) {
        guard case .record(let rows) = value, !rows.isEmpty else {
            defaults.removeObject(forKey: cacheKey)
            return
        }
        let fields: [String: Self] = rows.compactMapValues { row -> Self? in
            guard case .record(let parts) = row else { return nil }
            return Self(title: parts["title"]?.text, body: parts["body"]?.text)
        }
        let cache: Cache = .init(origin: origin, client: client, fields: fields)
        defaults.set(try? JSONEncoder().encode(cache), forKey: cacheKey)
    }

    public static func read(
        kind: String?, origin: URL, client: String, defaults: UserDefaults, isDraftReady: Bool = false
    ) -> Self? {
        guard let data = defaults.data(forKey: cacheKey),
            let cache = try? JSONDecoder().decode(Cache.self, from: data),
            cache.origin == origin, cache.client == client
        else { return nil }
        switch kind {
        case "thread.answered": return cache.fields["answer"]
        case "thread.failed": return cache.fields["failure"]
        case "thread.heard": return cache.fields["heard"]
        case "calendar.added": return cache.fields["calendar"]
        case "exactAlert.matched": return cache.fields["exactAlert"]
        case "requestForOwner.new": return cache.fields[isDraftReady ? "draftReady" : "requestPreviewUnavailable"]
        case "voice.waiting": return cache.fields["voiceWaiting"]
        default: return nil
        }
    }

    private static func expand(_ template: String?, _ original: String) -> String {
        guard let template, !template.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return original }
        return template.replacingOccurrences(of: "{original}", with: original)
    }

    public func title(of original: String) -> String { Self.expand(title, original) }
    public func body(of original: String) -> String { Self.expand(body, original) }
}

extension SettingsView {
    /// Optional per-alert templates from the latest settings read.
    public var notificationWording: SettingValue? { setting("phone.notificationWording")?.value }
}
