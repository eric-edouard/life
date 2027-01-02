import Foundation

/// The Google accounts the computer holds (`GET /google-accounts`, `google-accounts.ts`), in Life's own words.
public struct GoogleAccounts: Decodable, Equatable, Sendable {
    public let accounts: [GoogleAccount]
    /// Under the page's row in Data sources.
    public let summary: String

    public init(accounts: [GoogleAccount], summary: String) { (self.accounts, self.summary) = (accounts, summary) }
}

public struct GoogleAccount: Decodable, Hashable, Identifiable, Sendable {
    public var id: String { address }
    public let address: String
    /// Under its address: what Life reads from it, or what is wrong.
    public let line: String
    /// What Life does with it, on its own page.
    public let about: String
    /// Only a new sign-in mends it.
    public let needsSignIn: Bool
    /// What its removal changes, said before he confirms.
    public let removal: String

    public init(address: String, line: String, about: String, needsSignIn: Bool = false, removal: String) {
        self.address = address
        self.line = line
        self.about = about
        self.needsSignIn = needsSignIn
        self.removal = removal
    }
}
