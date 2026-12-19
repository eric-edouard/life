/// Request to `reconnect_messaging_network`: start a bridge sign-in on the phone (`network`, optional `flow`), or
/// advance one `cookies`, `user_input`, or `display_and_wait` step. An unset field is left out on the wire.
public struct NetworkReconnectRequest: Encodable, Sendable, Equatable {
    private enum Key: CodingKey { case answers, flow, loginId, network, stepId, type }

    /// Network source id (for example `"whatsapp"`).
    public let network: String
    /// Requested login flow (`"phone"` or `"qr"`) when starting.
    public var flow: String?
    /// Bridge login identifier of the step being advanced.
    public var loginId: String?
    /// Bridge step identifier of the step being advanced.
    public var stepId: String?
    /// Kind of the step being advanced (`"cookies"`, `"user_input"`, or `"display_and_wait"`).
    public var type: String?
    /// Answers of a `user_input` or `cookies` step.
    public var answers: [String: String] = [:]

    /// Builds a request that starts signing in to `network`.
    public static func start(_ network: String, flow: String? = nil) -> Self { Self(network: network, flow: flow) }

    /// Builds a request that advances `step` of `network`, optionally carrying `answers`.
    public static func answering(
        _ step: NetworkReconnectStep, of network: String, with answers: [String: String] = [:]
    ) -> Self {
        Self(
            network: network, loginId: step.loginId, stepId: step.stepId, type: step.type.rawValue,
            answers: answers)
    }

    /// Leaves out empty `answers`: the server refuses them on start.
    public func encode(to encoder: any Encoder) throws {
        var container: KeyedEncodingContainer<Key> = encoder.container(keyedBy: Key.self)
        try container.encode(network, forKey: .network)
        try container.encodeIfPresent(flow, forKey: .flow)
        try container.encodeIfPresent(loginId, forKey: .loginId)
        try container.encodeIfPresent(stepId, forKey: .stepId)
        try container.encodeIfPresent(type, forKey: .type)
        if !answers.isEmpty { try container.encode(answers, forKey: .answers) }
    }
}
