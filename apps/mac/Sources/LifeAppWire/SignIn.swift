import Foundation

// One local messaging network sign-in, as `POST /network/sign-in` on `LOCAL_PORT` takes and answers it
// (`apps/server/src/host/messaging/network-sign-in.ts`): the request, the step it answers with, and the reply.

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
        _ step: SignInStep, of network: String, flow: String? = nil, with answers: [String: String]?
    ) -> Self {
        Self(
            network: network, flow: flow, loginId: step.loginId, stepId: step.stepId, type: step.type.rawValue,
            answers: answers)
    }
}

public struct SignInStep: Decodable, Sendable, Equatable {
    public enum Kind: String, Decodable, Sendable {
        case appKeys = "app_keys"
        case userInput = "user_input"
        case cookies
        case displayAndWait = "display_and_wait"
        case unknown

        public init(from decoder: any Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Self(rawValue: raw) ?? .unknown
        }
    }

    public struct Field: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        public let name: String
        public let type: String?
        public let description: String?
    }

    public struct Cookies: Decodable, Sendable, Equatable {
        public let url: URL
        public let userAgent: String?
        public let waitForUrlPattern: String?
        public let extractJs: String?
        public let fields: [CookieField]
    }

    public struct CookieField: Decodable, Sendable, Equatable {
        public let id: String
        public let required: Bool
        public let sources: [Source]
    }

    public struct Source: Decodable, Sendable, Equatable {
        public enum Kind: String, Decodable, Sendable {
            case cookie
            case localStorage = "local_storage"
            case requestHeader = "request_header"
            case requestBody = "request_body"
            case special
            case unknown

            public init(from decoder: any Decoder) throws {
                let raw = try decoder.singleValueContainer().decode(String.self)
                self = Self(rawValue: raw) ?? .unknown
            }
        }

        public let type: Kind
        public let name: String
        public let cookieDomain: String?
        public let requestUrlRegex: String?
    }

    public struct Display: Decodable, Sendable, Equatable {
        public enum Kind: String, Decodable, Sendable {
            case qr
            case code
            case emoji
            case nothing
            case unknown

            public init(from decoder: any Decoder) throws {
                let raw = try decoder.singleValueContainer().decode(String.self)
                self = Self(rawValue: raw) ?? .unknown
            }
        }

        public let type: Kind
        public let data: String?
    }

    public let loginId: String
    public let stepId: String
    public let type: Kind
    public let instructions: String?
    public let opens: URL?
    public let fallbackFlow: String?
    public let fields: [Field]?
    public let cookies: Cookies?
    public let display: Display?
}

public enum SignInReply: Equatable, Sendable {
    case step(SignInStep)
    case waiting
    case done

    private struct Wire: Decodable {
        let status: String
        let step: SignInStep?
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
