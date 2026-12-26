import Foundation

/// Decodes `life-eventkit access status` JSON output (`{"contacts": "authorized", ...}`).
public enum EventKitAccessWire {
    public static func decodeStatus(from data: Data) throws -> [String: String] {
        try JSONDecoder().decode([String: String].self, from: data)
    }
}
