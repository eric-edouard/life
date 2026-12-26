import Foundation

/// Request to `reconnect_messaging_network`: start a bridge sign-in on the phone (`network`, optional `flow`), or
/// advance one `cookies`, `user_input`, or `display_and_wait` step. Never carries Mac-only fields such as
/// `useExternalBrowser`.
public struct NetworkReconnectRequest: Encodable, Sendable, Equatable {
    private enum Key: CodingKey { case answers, flow, loginId, network, stepId, type }

    /// Network source id (for example `"whatsapp"`).
    public var network: String
    /// Requested login flow (`"phone"` or `"qr"`) when starting a phone reconnect.
    public var flow: String?
    /// Bridge login identifier of the step being advanced.
    public var loginId: String?
    /// Bridge step identifier of the step being advanced.
    public var stepId: String?
    /// Kind of the step being advanced (`"cookies"`, `"user_input"`, or `"display_and_wait"`).
    public var type: String?
    /// Answers of a `user_input` or `cookies` step.
    public var answers: [String: String]?

    /// Canonical sign-in request for `BridgeSignInMachine`.
    internal var bridgeRequest: BridgeSignInRequest {
        BridgeSignInRequest(
            network: network,
            flow: flow,
            loginId: loginId,
            stepId: stepId,
            type: type,
            answers: answers
        )
    }

    /// Creates a phone bridge reconnect request.
    public init(
        network: String,
        flow: String? = nil,
        loginId: String? = nil,
        stepId: String? = nil,
        type: String? = nil,
        answers: [String: String]? = nil
    ) {
        self.network = network
        self.flow = flow
        self.loginId = loginId
        self.stepId = stepId
        self.type = type
        self.answers = answers
    }

    internal init(_ request: BridgeSignInRequest) {
        self.init(
            network: request.network,
            flow: request.flow,
            loginId: request.loginId,
            stepId: request.stepId,
            type: request.type,
            answers: request.answers
        )
    }

    /// Builds a request that starts reconnecting `network` from the phone.
    public static func start(_ network: String, flow: String? = nil) -> Self {
        Self(network: network, flow: flow)
    }

    /// Builds a request that advances `step` of `network`, optionally carrying `flow` and `answers`.
    public static func answering(
        _ step: BridgeSignInStep,
        of network: String,
        flow: String? = nil,
        with answers: [String: String]? = nil
    ) -> Self {
        Self(
            network: network,
            flow: flow,
            loginId: step.loginId,
            stepId: step.stepId,
            type: step.type.rawValue,
            answers: answers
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
    }
}
