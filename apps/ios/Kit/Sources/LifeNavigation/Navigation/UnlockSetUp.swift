/// Setting up Unlock from one tap: each step still missing, in order, stopping at the first that fails and saying
/// which. The phone and the computer are the app's, so a test can stand in for both.
@preconcurrency @MainActor
public struct UnlockSetUp<Key> {
    let state: @MainActor () -> UnlockState
    let reread: @MainActor () async -> Bool
    let turnOn: @MainActor () async -> String?
    let makeKey: @MainActor () throws -> Key
    let sendKey: @MainActor (Key) async throws -> Void
    let openOnComputer: @MainActor () async -> String?
    let reason: @MainActor (any Error) -> String

    /// `reread`: whether the computer answered. `makeKey`: a new key, already kept on this phone.
    @preconcurrency
    public init(
        state: @escaping @MainActor () -> UnlockState, reread: @escaping @MainActor () async -> Bool,
        turnOn: @escaping @MainActor () async -> String?, makeKey: @escaping @MainActor () throws -> Key,
        sendKey: @escaping @MainActor (Key) async throws -> Void,
        openOnComputer: @escaping @MainActor () async -> String?, reason: @escaping @MainActor (any Error) -> String
    ) {
        self.state = state
        self.reread = reread
        self.turnOn = turnOn
        self.makeKey = makeKey
        self.sendKey = sendKey
        self.openOnComputer = openOnComputer
        self.reason = reason
    }

    /// Nil once the computer shows its step, or nothing was missing; else what failed and why. `again`: his Set up again,
    /// a new key though one works or waits. Judged from a fresh read alone: which keys must stay depends on it.
    public func run(again: Bool = false) async -> String? {
        let unread = "Life couldn’t read it from your computer. Try again."
        guard await reread() else { return unread }
        if state() == .off {
            if let why = await turnOn() { return said(.turnOn, why) }
            guard await reread(), state() != .off else { return unread }
        }
        let now = state()
        guard now != .unknown else { return unread }
        for step in again && now.offersSetUpAgain ? [.sendKey, .openOnComputer] : now.steps {
            let why: String?
            switch step {
            case .turnOn: why = await turnOn()
            case .sendKey: why = await sendNewKey()
            case .openOnComputer: why = await openOnComputer()
            }
            if let why { return said(step, why) }
        }
        return nil
    }

    /// Kept on the phone before it goes: the computer may have it even when its answer is lost.
    private func sendNewKey() async -> String? {
        let before = state()
        do {
            let key = try makeKey()
            try await sendKey(key)
            _ = await reread()
            return nil
        } catch {
            let why = reason(error)
            _ = await reread()
            if case .approveOnComputer = state(), state() != before { return nil }
            return why
        }
    }

    private func said(_ step: UnlockState.Step, _ why: String) -> String { "\(step.failed) \(why)" }
}
