import Foundation

/// His typing, shown in a chat (D11, §10.5): only while his per-network switch and the chat both take it (`isAllowed`),
/// else never called, so nothing leaves. His first keystroke says on; steady typing renews it every 10 s (the network's
/// own timeout is 15 s), never more often; 10 s with no keystroke, Send, an emptied field, leaving the page or the app
/// going away say off at once. Words put in the field for him (a suggestion, a draft) are not typing. Fire and forget.
@MainActor
public final class ComposerTyping {
    /// How often typing is renewed while he types, and how long with no keystroke ends it.
    public static let every: Duration = .seconds(10)

    /// His switch for the network and the chat's `takes.typing`, both on.
    public var isAllowed = false
    private let act: @MainActor (Bool) -> Void
    private let now: @Sendable () -> Date
    private let sleep: @Sendable (Duration) async throws -> Void
    private var onSince: Date?
    private var idle: Task<Void, Never>?
    /// Words last put in the field for him: the field changing to them is not his keystroke.
    private var loaded: String?

    public init(
        now: @escaping @Sendable () -> Date = { Date() },
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        act: @escaping @MainActor (Bool) -> Void
    ) {
        (self.now, self.sleep, self.act) = (now, sleep, act)
    }

    /// Words go in the field that he did not type.
    public func load(_ text: String) { loaded = text }

    /// The field's text changed to `text`.
    public func changed(to text: String) {
        if text == loaded { return }
        loaded = nil
        guard !text.isEmpty else { stop(); return }
        guard isAllowed else { return }
        let at = now()
        if onSince.map({ at.timeIntervalSince($0) >= Double(Self.every.components.seconds) }) ?? true {
            act(true)
            onSince = at
        }
        idle?.cancel()
        idle = Task { [weak self, sleep] in
            do { try await sleep(Self.every) } catch { return }
            self?.stop()
        }
    }

    /// Off at once, if on: Send, leaving the page, the app going away.
    public func stop() {
        idle?.cancel()
        idle = nil
        guard onSince != nil else { return }
        onSince = nil
        act(false)
    }
}
