import Foundation

/// A press belonging to a listening wake must survive suspension before either upload starts.
/// A released press stays here until the uploader has durably accepted its id.
@MainActor
public final class WakePresses {
    private struct Held: Codable {
        let pairing: String
        let wake: Date
        let press: ShortPress
        var released = false
    }

    private let file: URL
    private var held: [Held]?
    private var inFlight = Set<String>()
    private var live = Set<String>()

    public init(file: URL) { self.file = file }

    private func read() throws -> [Held] {
        if let held { return held }
        do {
            let saved = try JSONDecoder().decode([Held].self, from: Data(contentsOf: file))
            held = saved
            return saved
        } catch CocoaError.fileReadNoSuchFile {
            held = []
            return []
        }
    }

    private func save(_ items: [Held]) throws {
        if items.isEmpty {
            try clear()
        } else {
            try JSONEncoder().encode(items).write(to: file, options: .atomic)
            held = items
        }
    }

    public func clear() throws {
        held = []
        inFlight.removeAll()
        live.removeAll()
        do { try FileManager.default.removeItem(at: file) } catch CocoaError.fileNoSuchFile {}
    }

    public func hold(_ press: ShortPress, wake: Date, pairing: String) throws {
        let items = try read().filter { $0.pairing == pairing }
        try save(items + [Held(pairing: pairing, wake: wake, press: press)])
        live.insert(press.id)
    }

    public func resolve(
        pairing: String, liveOnly: Bool = false, decision: (Date) -> Bool?
    ) throws -> [ShortPress] {
        let saved = try read()
        guard !saved.isEmpty else { return [] }
        var changed = false
        let items = saved.compactMap { item -> Held? in
            guard item.pairing == pairing else { changed = true; return nil }
            guard !item.released, !liveOnly || live.contains(item.press.id),
                let release = decision(item.wake) else { return item }
            changed = true
            guard release else { return nil }
            var released = item
            released.released = true
            return released
        }
        if changed { try save(items) }
        return items.filter { $0.released && inFlight.insert($0.press.id).inserted }.map(\.press)
    }

    public func queued(_ id: String, success: Bool) throws {
        inFlight.remove(id)
        live.remove(id)
        if success { try save(read().filter { $0.press.id != id }) }
    }
}
