import LifeWire
import Observation

/// Drives one messaging bridge reconnect step by step against `reconnect_messaging_network`.
@preconcurrency @MainActor @Observable
public final class NetworkReconnectStore {
    /// Current stage of the phone-side bridge reconnect flow.
    public enum Phase: Equatable, Sendable {
        case done
        case failed(String)
        case idle
        /// This app is too old for the step asked: Updates is the way on.
        case needsUpdate(String)
        case sending(BridgeSignInStep)
        case starting
        case step(BridgeSignInStep)
        case waiting(BridgeSignInStep)

        init(_ phase: BridgeSignInPhase) {
            switch phase {
            case .done: self = .done
            case .failed(let reason): self = .failed(reason)
            case .needsUpdate(let reason): self = .needsUpdate(reason)
            case .sending(let step): self = .sending(step)
            case .starting: self = .starting
            // The network's own keys are typed at the computer, whatever this app's version.
            case .step(let step) where step.type == .appKeys: self = .failed("Finish this sign-in on your computer.")
            case .step(let step): self = .step(step)
            case .waiting(let step): self = .waiting(step)
            }
        }

        var bridgePhase: BridgeSignInPhase? {
            switch self {
            case .done: .done
            case .failed(let reason): .failed(reason)
            case .idle: nil
            case .needsUpdate(let reason): .needsUpdate(reason)
            case .sending(let step): .sending(step)
            case .starting: .starting
            case .step(let step): .step(step)
            case .waiting(let step): .waiting(step)
            }
        }
    }

    /// Network source id being reconnected (for example `"whatsapp"`).
    public let network: String
    /// Current UI phase of the reconnect flow.
    public private(set) var phase: Phase = .idle
    /// His part of this sign-in's first step is done, as the network showed: it waits, or he signed in on its own page.
    /// A failure after that is the connection's; a number or a password it refused never is.
    public private(set) var hasBegun: Bool = false

    private let call: @Sendable (NetworkReconnectRequest) async throws -> NetworkReconnectReply
    private let onDone: (@Sendable () async -> Void)?
    private var task: Task<Void, Never>?
    private var isStopped: Bool = false

    /// Creates a store for reconnecting `network` via `call`, invoking `onDone` once linked.
    @preconcurrency
    public init(
        network: String, onDone: (@Sendable () async -> Void)? = nil,
        call: @escaping @Sendable (NetworkReconnectRequest) async throws -> NetworkReconnectReply
    ) {
        self.network = network
        self.onDone = onDone
        self.call = call
    }

    /// Maps a reconnect error to its resting phase (an already-signed-in network answers `done`, never an error).
    public static func ending(_ error: any Error) -> Phase {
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
        case .cancelled: .idle
        }
    }

    /// Starts (or restarts) a sign-in flow for `network`, optionally overriding `flow` (`"phone"` or `"qr"`).
    public func start(flow: String? = nil) {
        hasBegun = false
        begin(.starting, .start(network, flow: flow))
    }

    /// Submits non-secret form answers for the active `user_input` step.
    public func submit(_ answers: [String: String]) {
        guard case .step(let step) = phase else { return }
        if step.type == .cookies { hasBegun = true }
        begin(.sending(step), .answering(step, of: network, with: answers))
    }

    private func begin(_ shown: Phase, _ request: NetworkReconnectRequest) {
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
    public func run(_ first: NetworkReconnectRequest) async {
        var hasRetried: Bool = false
        let call: @Sendable (NetworkReconnectRequest) async throws -> NetworkReconnectReply = self.call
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
                currentPhase: { self.phase.bridgePhase },
                onReply: { hasRetried = false },
                onPhase: { next in
                    if case .waiting = next { self.hasBegun = true }
                    await self.rest(at: Phase(next))
                },
                shouldRetry: { error, current in
                    // A wait's dropped stream is asked again once.
                    if case .waiting = current, MCPError.of(error) == .streamDropped, !hasRetried {
                        hasRetried = true
                        return true
                    }
                    return false
                },
                onError: { error in
                    await self.rest(at: Self.ending(error))
                }
            ),
            send: { request in try await call(request).bridgeReply }
        )
    }

    private func rest(at ending: Phase) async {
        phase = ending
        if ending == .done { await onDone?() }
    }

    deinit {
        // Explicit deinitializer for SwiftLint `required_deinit`.
    }
}
