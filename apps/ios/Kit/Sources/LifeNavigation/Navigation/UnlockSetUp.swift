/// Setting up Unlock from one tap: each step still missing, in order, stopping at the first that fails and saying
/// which. The phone and the computer are the app's, so a test can stand in for both.
@preconcurrency @MainActor
public struct UnlockSetUp<Key> {
    let state: @MainActor () -> UnlockState
    let turnOn: @MainActor () async -> String?
    let makeKey: @MainActor () throws -> Key
    let sendKey: @MainActor (Key) async throws -> Void
    let keepKey: @MainActor (Key) throws -> Void
    let reread: @MainActor () async -> Void
    let openOnComputer: @MainActor () async -> String?
    let reason: @MainActor (any Error) -> String

    @preconcurrency
    public init(
        state: @escaping @MainActor () -> UnlockState, turnOn: @escaping @MainActor () async -> String?,
        makeKey: @escaping @MainActor () throws -> Key, sendKey: @escaping @MainActor (Key) async throws -> Void,
        keepKey: @escaping @MainActor (Key) throws -> Void, reread: @escaping @MainActor () async -> Void,
        openOnComputer: @escaping @MainActor () async -> String?, reason: @escaping @MainActor (any Error) -> String
    ) {
        self.state = state
        self.turnOn = turnOn
        self.makeKey = makeKey
        self.sendKey = sendKey
        self.keepKey = keepKey
        self.reread = reread
        self.openOnComputer = openOnComputer
        self.reason = reason
    }

    /// Nil once the computer shows its step, or nothing was missing; else what failed and why. `again`: his Set up again,
    /// a new key though this one works.
    public func run(again: Bool = false) async -> String? {
        if state() == .off {
            if let why = await turnOn() { return said(.turnOn, why) }
            // The switch may be all that was missing: what comes next is judged from what the computer holds now.
            let now = state()
            if now == .off || now == .unknown { return "Life couldn’t read it back from your computer. Try again." }
        }
        let now = state()
        for step in again && now == .ready ? [.sendKey, .openOnComputer] : now.steps {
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

    /// Kept on the phone only once the computer has it.
    private func sendNewKey() async -> String? {
        do {
            let key = try makeKey()
            try await sendKey(key)
            try keepKey(key)
        } catch {
            return reason(error)
        }
        await reread()
        return nil
    }

    private func said(_ step: UnlockState.Step, _ why: String) -> String { "\(step.failed) \(why)" }
}
