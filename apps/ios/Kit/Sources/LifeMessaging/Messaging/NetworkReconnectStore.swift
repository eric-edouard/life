import LifeWire
import Observation

/// Drives one messaging bridge reconnect step by step against `reconnect_messaging_network`.
@preconcurrency @MainActor @Observable
public final class NetworkReconnectStore {
    /// Network source id being reconnected (for example `"whatsapp"`).
    public let network: String
    /// Current UI phase of the reconnect flow (`nil` when idle).
    public private(set) var phase: BridgeSignInPhase?
    /// His part of this sign-in's first step is done, as the network showed: it waits, or he signed in on its own page.
    /// A failure after that is the connection's; a number or a password it refused never is.
    public private(set) var hasBegun: Bool = false

    private let call: @Sendable (BridgeSignInRequest) async throws -> BridgeSignInReply
    private let onDone: (@Sendable () async -> Void)?
    private var task: Task<Void, Never>?
    private var isStopped: Bool = false

    /// Creates a store for reconnecting `network` via `call`, invoking `onDone` once linked.
    @preconcurrency
    public init(
        network: String, onDone: (@Sendable () async -> Void)? = nil,
        call: @escaping @Sendable (BridgeSignInRequest) async throws -> BridgeSignInReply
    ) {
        self.network = network
        self.onDone = onDone
        self.call = call
    }

    /// Maps a reconnect error to its resting phase (an already-signed-in network answers `done`, never an error).
    public static func ending(_ error: any Error) -> BridgeSignInPhase? {
        switch MCPError.of(error) {
        case .refused(let why), .invalidArguments(let why):
            .failed(BridgeSignInMachine.cleanRefusal(why))
        case .needsUpdate(let why): .needsUpdate(why)
        case .offline: .failed("This iPhone has no internet connection.")
        case .unreachable, .timedOut, .streamDropped: .failed("Your computer isn’t answering right now. Try again.")
        case .notPaired: .failed("This phone isn’t paired with your computer.")
        case .unknownPhone: .failed(MCPError.unknownPhone.reason)
        case .wrongCode: .failed("That code didn’t match, or it expired. Try again.")
        case .failed(let why): .failed(why)
        case .alreadyRemoved: .failed(MCPError.alreadyRemoved.reason)
        case .gone: .failed("That sign-in expired. Try again.")
        case .cancelled: nil
        }
    }

    /// Starts (or restarts) a sign-in flow for `network`, optionally overriding `flow` (`"phone"` or `"qr"`).
    public func start(flow: String? = nil) {
        hasBegun = false
        begin(.starting, .start(network, flow: flow))
    }

    /// Submits non-secret form answers for the active `user_input` step.
    public func submit(_ answers: [String: String]) {
        guard case .step(let step)? = phase else { return }
        if step.type == .cookies { hasBegun = true }
        begin(.sending(step), .answering(step, of: network, with: answers))
    }

    private func begin(_ shown: BridgeSignInPhase, _ request: BridgeSignInRequest) {
        task?.cancel()
        isStopped = false
        phase = shown
        task = Task { await run(request) }
    }

    /// Cancels any active request or `display_and_wait` poll when the user leaves the page.
    public func stop() {
        isStopped = true
        task?.cancel()
        task = nil
    }

    /// Runs one exchange (and any follow-up `display_and_wait` polls) to a resting state.
    public func run(_ first: BridgeSignInRequest) async {
        var hasRetried: Bool = false
        let call: @Sendable (BridgeSignInRequest) async throws -> BridgeSignInReply = self.call
        await BridgeSignInMachine.run(
            initial: first,
            config: .init(
                network: network,
                unsupportedSteps: [.unknown],
                needsUpdate: "Update Life on this device to finish this sign-in.",
                unreadable: "Life’s sign-in response couldn’t be read."
            ),
            hooks: .init(
                isActive: { !self.isStopped && !Task.isCancelled },
                currentPhase: { self.phase },
                onReply: { hasRetried = false },
                onPhase: { next in
                    if case .waiting = next { self.hasBegun = true }
                    // The network's own keys are typed at the computer, whatever this app's version.
                    let resolved: BridgeSignInPhase =
                        if case .step(let step) = next, step.type == .appKeys {
                            .failed("Finish this sign-in on your computer.")
                        } else {
                            next
                        }
                    await self.rest(at: resolved)
                },
                shouldRetry: { error, current in
                    // A wait's dropped stream is asked again once.
                    if case .waiting? = current, MCPError.of(error) == .streamDropped, !hasRetried {
                        hasRetried = true
                        return true
                    }
                    return false
                },
                onError: { error in
                    await self.rest(at: Self.ending(error))
                }
            ),
            send: call
        )
    }

    private func rest(at ending: BridgeSignInPhase?) async {
        phase = ending
        if ending == .done { await onDone?() }
    }

    deinit {
        // Explicit deinitializer for SwiftLint `required_deinit`.
    }
}
