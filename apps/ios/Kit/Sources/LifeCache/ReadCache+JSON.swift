import Foundation
import LifeWire
import Wire

extension ReadCache {
    public func loadJSON<T: Decodable>(_ key: String, restored: inout Bool) -> T? {
        switch loadForMigration(key) {
        case .missing: restored = true
        // Locked before first unlock: keep the file authoritative and try again once it opens.
        case .unavailable: break
        // A file no build can read again (a changed shape, a cut-off write) counts as none, or nothing saves again.
        case .unreadable: restored = true
        case let .loaded(text, _):
            restored = true
            return try? JSONDecoder.json().decode(T.self, from: Data(text.utf8))
        }
        return nil
    }

    public func storeJSON(_ value: some Encodable, key: String) {
        if let data = try? JSONEncoder().encode(value) { store(String(decoding: data, as: UTF8.self), key: key) }
    }
}
