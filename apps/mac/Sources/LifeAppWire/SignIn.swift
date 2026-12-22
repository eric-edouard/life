import Foundation
import LifeWire

// One local messaging network sign-in, as `POST /network/sign-in` on `LOCAL_PORT` takes and answers it
// (`apps/server/src/host/messaging/network-sign-in.ts`): the request and the reply, around LifeWire's
// `BridgeSignInStep`.

public enum NetworkSignInError: Error {
    case refused(String)
    case unreachable
}

public struct SignInRequest: Encodable, Sendable, Equatable {
    public var network: String
    public var flow: String?
    public var loginId: String?
    public var stepId: String?
    public var type: String?
    public var answers: [String: String]?

    public static func start(_ network: String, flow: String? = nil) -> Self {
        Self(network: network, flow: flow)
    }

    public static func answering(
        _ step: BridgeSignInStep, of network: String, flow: String? = nil, with answers: [String: String]?
    ) -> Self {
        Self(
            network: network, flow: flow, loginId: step.loginId, stepId: step.stepId, type: step.type.rawValue,
            answers: answers)
    }
}

public enum SignInReply: Equatable, Sendable {
    case step(BridgeSignInStep)
    case waiting
    case done

    private struct Wire: Decodable {
        let status: String
        let step: BridgeSignInStep?
    }

    public static func parsed(_ data: Data) throws -> Self {
        let wire = try JSONDecoder().decode(Wire.self, from: data)
        switch (wire.status, wire.step) {
        case ("step", let step?): return .step(step)
        case ("waiting", _): return .waiting
        case ("done", _): return .done
        default: throw NetworkSignInError.refused("Life's sign-in response couldn't be read.")
        }
    }
}
