import Foundation
import Wire

/// `change_ai_account`'s arguments: one act on the one account named, sent only after "Are you sure?".
public struct AIAccountChangeRequest: Encodable, Sendable, Equatable {
    public enum Act: String, Encodable, Sendable {
        case useSavedReset = "use_saved_reset"
        case allowUsageAccess = "allow_usage_access"
    }

    public let act: Act
    public let instanceId: String
    public let confirmed = true
    /// The saved resets he saw: Life refuses when the number changed, so a second tap spends nothing.
    public let savedCount: Int?
    public let creditId: String?

    /// Uses one saved reset of `account`; `creditId` is the one he chose among `savedResets.options`. Nil: none saved.
    public static func useSavedReset(of account: AccountPlanUsage, creditId: String? = nil) -> Self? {
        guard let saved = account.savedResets, saved.count > 0 else { return nil }
        return Self(
            act: .useSavedReset, instanceId: account.instanceId, savedCount: saved.count, creditId: creditId)
    }

    public static func allowUsageAccess(to account: AccountPlanUsage) -> Self {
        Self(act: .allowUsageAccess, instanceId: account.instanceId, savedCount: nil, creditId: nil)
    }

    /// What to say when the answer never came: it may have happened, so never "failed".
    public var unsure: AIAccountChanged {
        let what =
            act == .useSavedReset ? "Your saved reset may have been used." : "Usage access may have been allowed."
        return AIAccountChanged(result: .unsure, note: "\(what) Check this account before trying again.", usage: nil)
    }
}

/// `change_ai_account`'s answer.
public struct AIAccountChanged: Decodable, Sendable, Equatable {
    /// `unsure`: it may have happened. Say `note`, never that it failed, and never send it again by itself.
    public enum Result: String, UnknownTolerant, Sendable {
        case done, unsure
        case unknown
    }

    public let result: Result
    public let note: String?
    /// The account's usage read after it; nil when it couldn't be read.
    public let usage: AccountPlanUsage?

    public static func parsed(_ text: String) throws -> Self {
        try JSONDecoder.wire.decode(Self.self, from: Data(text.utf8))
    }
}
