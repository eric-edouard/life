import Foundation

/// Shared active and terminal phases of a messaging bridge sign-in across Mac and iPhone clients.
public enum BridgeSignInPhase: Equatable, Sendable {
    case done
    case failed(String)
    /// A step kind this client doesn't know: it is the older side.
    case needsUpdate(String)
    case sending(BridgeSignInStep)
    case starting
    case step(BridgeSignInStep)
    case waiting(BridgeSignInStep)
}

/// Canonical server answer to a messaging bridge sign-in step (`POST /network/sign-in` and
/// `reconnect_messaging_network`).
public enum BridgeSignInReply: Decodable, Equatable, Sendable, ParsedRead {
    case done
    case step(BridgeSignInStep)
    case waiting

    private struct WireReply: Decodable {
        let status: String
        let step: BridgeSignInStep?
        let loginId: String?
        let stepId: String?
        let network: String?
    }

    /// Decodes the tagged union wire reply.
    public init(from decoder: any Decoder) throws {
        let wire: WireReply = try WireReply(from: decoder)
        switch (wire.status, wire.step, wire.loginId, wire.stepId, wire.network) {
        case ("step", let step?, _, _, _):
            self = .step(step)
        case ("waiting", _, _?, _?, _):
            self = .waiting
        case ("done", _, _, _, _?):
            self = .done
        default:
            throw DecodingError.dataCorrupted(
                .init(codingPath: decoder.codingPath, debugDescription: "Unknown sign-in reply: \(wire.status)")
            )
        }
    }
}

/// Wire request to start or advance a messaging bridge sign-in step. An unset or empty `answers` map is omitted on the
/// wire because the server refuses empty answers on start.
public struct BridgeSignInRequest: Encodable, Sendable, Equatable {
    private enum Key: CodingKey { case answers, flow, loginId, network, stepId, type, useExternalBrowser }

    /// Network source id (for example `"whatsapp"`).
    public var network: String
    /// Requested login flow (`"phone"` or `"qr"`) when starting or advancing `app_keys`.
    public var flow: String?
    /// Bridge login identifier of the step being advanced.
    public var loginId: String?
    /// Bridge step identifier of the step being advanced.
    public var stepId: String?
    /// Kind of the step being advanced (`"cookies"`, `"user_input"`, `"app_keys"`, or `"display_and_wait"`).
    public var type: String?
    /// Answers of a `user_input`, `app_keys`, or `cookies` step.
    public var answers: [String: String]?
    /// When true (Mac default), handles `cookies` steps in Life's isolated external Chrome window.
    public var useExternalBrowser: Bool?

    /// Creates a bridge sign-in request.
    public init(
        network: String,
        flow: String? = nil,
        loginId: String? = nil,
        stepId: String? = nil,
        type: String? = nil,
        answers: [String: String]? = nil,
        useExternalBrowser: Bool? = nil
    ) {
        self.network = network
        self.flow = flow
        self.loginId = loginId
        self.stepId = stepId
        self.type = type
        self.answers = answers
        self.useExternalBrowser = useExternalBrowser
    }

    /// Builds a request that starts signing in to `network`.
    public static func start(_ network: String, flow: String? = nil, useExternalBrowser: Bool? = nil) -> Self {
        Self(network: network, flow: flow, useExternalBrowser: useExternalBrowser)
    }

    /// Builds a request that advances `step` of `network`, optionally carrying `flow` and `answers`.
    public static func answering(
        _ step: BridgeSignInStep,
        of network: String,
        flow: String? = nil,
        with answers: [String: String]? = nil,
        useExternalBrowser: Bool? = nil
    ) -> Self {
        Self(
            network: network,
            flow: flow,
            loginId: step.loginId,
            stepId: step.stepId,
            type: step.type.rawValue,
            answers: answers,
            useExternalBrowser: useExternalBrowser
        )
    }

    /// Leaves out nil or empty `answers`: the server refuses them on start.
    public func encode(to encoder: any Encoder) throws {
        var container: KeyedEncodingContainer<Key> = encoder.container(keyedBy: Key.self)
        try container.encode(network, forKey: .network)
        try container.encodeIfPresent(flow, forKey: .flow)
        try container.encodeIfPresent(loginId, forKey: .loginId)
        try container.encodeIfPresent(stepId, forKey: .stepId)
        try container.encodeIfPresent(type, forKey: .type)
        if let answers, !answers.isEmpty {
            try container.encode(answers, forKey: .answers)
        }
        if useExternalBrowser == true {
            try container.encode(true, forKey: .useExternalBrowser)
        }
    }
}

/// Pure transition rules and `display_and_wait` poll loop shared by Mac (`NetworkSignIn`) and iPhone
/// (`NetworkReconnectStore`).
public enum BridgeSignInMachine {
    /// Static client configuration for one bridge sign-in run.
    public struct Config: Sendable {
        /// Network source id (for example `"whatsapp"`).
        public let network: String
        /// Step kinds this client does not support and must reject with `needsUpdate`.
        public let unsupportedSteps: Set<BridgeSignInStep.Kind>
        /// Failure copy shown when an unsupported step kind arrives.
        public let needsUpdate: String
        /// Failure copy shown when `.waiting` arrives without an active `.waiting(step)` phase.
        public let unreadable: String

        /// Creates a sign-in machine configuration.
        public init(
            network: String,
            unsupportedSteps: Set<BridgeSignInStep.Kind>,
            needsUpdate: String,
            unreadable: String
        ) {
            self.network = network
            self.unsupportedSteps = unsupportedSteps
            self.needsUpdate = needsUpdate
            self.unreadable = unreadable
        }
    }

    /// Hooks supplied by the Mac or iPhone store to drive one `run` exchange.
    @preconcurrency @MainActor
    public struct Hooks {
        /// Returns false once the caller has stopped, been cancelled, or been superseded by a newer run.
        public let isActive: @MainActor () -> Bool
        /// Current shared sign-in phase of the caller.
        public let currentPhase: @MainActor () -> BridgeSignInPhase?
        /// Called once a reply arrives while still active.
        public let onReply: @MainActor () -> Void
        /// Applies a new shared phase to the caller.
        public let onPhase: @MainActor (BridgeSignInPhase) async -> Void
        /// Returns true to retry the same request after a transient error.
        public let shouldRetry: @MainActor (any Error, BridgeSignInPhase?) -> Bool
        /// Applies a terminal error to the caller.
        public let onError: @MainActor (any Error) async -> Void

        /// Creates run hooks for a sign-in driver.
        @preconcurrency
        public init(
            isActive: @escaping @MainActor () -> Bool,
            currentPhase: @escaping @MainActor () -> BridgeSignInPhase?,
            onReply: @escaping @MainActor () -> Void = { /* no reply hook */  },
            onPhase: @escaping @MainActor (BridgeSignInPhase) async -> Void,
            shouldRetry: @escaping @MainActor (any Error, BridgeSignInPhase?) -> Bool = { _, _ in false },
            onError: @escaping @MainActor (any Error) async -> Void
        ) {
            self.isActive = isActive
            self.currentPhase = currentPhase
            self.onReply = onReply
            self.onPhase = onPhase
            self.shouldRetry = shouldRetry
            self.onError = onError
        }
    }

    /// Result of applying one `BridgeSignInReply` to the current phase.
    public enum StepOutcome: Equatable, Sendable {
        /// Continue polling the already-active `display_and_wait` step without re-emitting the phase.
        case continueWaiting(BridgeSignInStep)
        /// Flow reached a resting phase (`.done`, `.step`, `.failed`, or `.needsUpdate`).
        case rest(BridgeSignInPhase)
        /// Enter `.waiting(step)` and begin polling `display_and_wait`.
        case startWaiting(BridgeSignInStep)
    }

    /// Prefix the bridge prepends to refusal errors when a step did not finish.
    public static let notDonePrefix: String = "Not done: "

    /// Strips the server's `"Not done: "` prefix from a refusal reason, leaving other reasons intact.
    public static func cleanRefusal(_ reason: String) -> String {
        reason.hasPrefix(notDonePrefix) ? String(reason.dropFirst(notDonePrefix.count)) : reason
    }

    /// Computes the next transition for `reply` given `currentPhase`.
    public static func advance(
        reply: BridgeSignInReply,
        currentPhase: BridgeSignInPhase?,
        config: Config
    ) -> StepOutcome {
        switch (reply, currentPhase) {
        case (.done, _):
            return .rest(.done)
        case (.step(let step), _) where step.type == .displayAndWait:
            return .startWaiting(step)
        case (.step(let step), _) where config.unsupportedSteps.contains(step.type):
            return .rest(.needsUpdate(config.needsUpdate))
        case (.step(let step), _):
            return .rest(.step(step))
        case (.waiting, .waiting(let step)):
            return .continueWaiting(step)
        case (.waiting, _):
            return .rest(.failed(config.unreadable))
        }
    }

    /// Runs one sign-in exchange and any follow-up `display_and_wait` polls until the flow rests or stops.
    @preconcurrency @MainActor
    public static func run(
        initial: BridgeSignInRequest,
        config: Config,
        hooks: Hooks,
        send: @Sendable (BridgeSignInRequest) async throws -> BridgeSignInReply
    ) async {
        var request: BridgeSignInRequest = initial
        while hooks.isActive() {
            let reply: BridgeSignInReply
            do {
                reply = try await send(request)
                guard hooks.isActive() else { return }
                hooks.onReply()
            } catch {
                guard hooks.isActive() else { return }
                if hooks.shouldRetry(error, hooks.currentPhase()) { continue }
                await hooks.onError(error)
                return
            }
            guard hooks.isActive() else { return }
            switch advance(reply: reply, currentPhase: hooks.currentPhase(), config: config) {
            case .rest(let nextPhase):
                await hooks.onPhase(nextPhase)
                return
            case .startWaiting(let step):
                await hooks.onPhase(.waiting(step))
                request = .answering(step, of: config.network, with: nil)
            case .continueWaiting(let step):
                request = .answering(step, of: config.network, with: nil)
            }
        }
    }
}
