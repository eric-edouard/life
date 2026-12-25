import LifeWire

/// How his tap on a setting ended.
public enum SettingSave: Equatable, Sendable {
    case saved
    /// Life's reason, in words.
    case refused(String)
    /// A newer pick of the same setting took its place before it was sent: Life never had this one.
    case passed

    public var refusal: String? { if case .refused(let why) = self { why } else { nil } }
}

/// His changes of one setting, sent one after the other: side by side, an older one landing late would be what Life
/// keeps.
@preconcurrency @MainActor
public final class SettingSaves {
    public static let unread = "Life couldn’t read this setting, so nothing changed. Try again."

    private var newestPick: [String: Int] = [:]
    private var busy: Set<String> = []
    private var waiting: [String: [CheckedContinuation<Void, Never>]] = [:]

    public init() { /* nothing is on its way */  }

    /// Runs `work` once every earlier one for `key` ended.
    public func inTurn<Answer: Sendable>(_ key: String, _ work: () async throws -> Answer) async rethrows -> Answer {
        if busy.contains(key) {
            await withCheckedContinuation { waiting[key, default: []].append($0) }
        } else {
            busy.insert(key)
        }
        defer {
            // The turn goes straight to the next in line, so nobody who comes meanwhile takes it.
            if waiting[key]?.isEmpty == false {
                waiting[key]?.removeFirst().resume()
            } else {
                busy.remove(key)
            }
        }
        return try await work()
    }

    /// His pick of a whole value (a level, an account): only the newest matters, so one passed by a newer pick while it
    /// waited is not sent. `send` gives Life's reason, nil when it was kept.
    public func pick(_ key: String, send: () async -> String?) async -> SettingSave {
        let mine = (newestPick[key] ?? 0) + 1
        newestPick[key] = mine
        return await inTurn(key) {
            guard newestPick[key] == mine else { return .passed }
            return await send().map(SettingSave.refused) ?? .saved
        }
    }

    /// His change of one part of a value that holds several (one source of all of them): made in its turn to what Life
    /// holds then (`read`, nil when it can't be read), never to what the screen showed at his tap, and never passed.
    public func change(
        _ key: String, read: () async -> SettingValue?, by change: (SettingValue) -> SettingValue,
        send: (SettingValue) async -> String?
    ) async -> SettingSave {
        await inTurn(key) {
            guard let held = await read() else { return .refused(Self.unread) }
            let next = change(held)
            guard next != held else { return .saved }
            return await send(next).map(SettingSave.refused) ?? .saved
        }
    }
}
