import Foundation

/// The computer's sign-ins this phone may finish (`GET /computer-sign-in`, `computer-sign-in-routes.ts`).
public struct ComputerSignInOffer: Decodable, Equatable, Sendable {
    /// An AI account there that needs a sign-in, by the name the computer gives it.
    public struct Account: Decodable, Equatable, Hashable, Identifiable, Sendable {
        public let id: String
        public let label: String

        public init(id: String, label: String) { (self.id, self.label) = (id, label) }
    }

    /// The computer steps that are only a sign-in: this phone does them itself.
    public static let steps: Set<String> = ["agents", "google"]

    public let accounts: [Account]
    /// The Google address the computer already knows, to sit in the field.
    public let googleAddress: String?

    public init(accounts: [Account], googleAddress: String? = nil) {
        (self.accounts, self.googleAddress) = (accounts, googleAddress)
    }
}

/// What `POST /computer-sign-in/start` answered: the page to open here, or that only the computer can.
public struct ComputerSignInStart: Decodable, Equatable, Sendable {
    public let flow: String?
    public let url: String?
    public let atComputer: Bool?

    public init(flow: String? = nil, url: String? = nil, atComputer: Bool? = nil) {
        (self.flow, self.url, self.atComputer) = (flow, url, atComputer)
    }
}
