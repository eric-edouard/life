import Foundation
import LifeWire
import LifeNavigation

/// Who takes over from his usual AI when its limit is reached, chosen on the computer. It serves Ask Life alone, and only
/// while Ask Life follows Agent AI: his other agents and the memory each keep their own account.
public struct BackupAI: Sendable, Equatable {
    /// The account he usually talks to; nil when none is signed in.
    public let usual: Account?
    /// Nil: nobody takes over.
    public let account: Account?
    /// The model it takes over with, in Life's words.
    public let model: String?
    /// Why the backup he chose never takes over; nil when it does.
    public let unused: Unused?

    /// As the computer decides it at each turn (`selectionForTurn`, `t3-runtime.ts`).
    public enum Unused: Sendable {
        /// Automatic work is off, Ask Life with it.
        case paused
        /// Ask Life is off for a reason this app doesn't know.
        case off
        case noAccount
        /// An AI of its own, which no backup replaces.
        case ownAI
        /// Its AI comes from setup, which only the first Claude or ChatGPT account may take over from.
        case fromSetup
        case sameAccount
    }

    public struct Account: Sendable, Equatable {
        /// Nil from a computer that sends its name alone.
        public let id: String?
        public let name: String
        /// From 0 to 1; nil when unknown.
        public let left: Double?

        public var isUsedUp: Bool { left.map { $0 < 0.01 } ?? false }
    }

    public var id: String? { account?.id }
    public var name: String? { account?.name }
    /// Ask Life goes on when the usual account is used up. A backup whose own use is unknown still counts: Life tries it.
    public var takesOver: Bool { unused == nil && account.map { !$0.isUsedUp } == true }

    /// `choices` are Agent AI's, which name an account T3 has no usage of.
    public init(_ overview: AIAccountsOverview, choices: [Setting.Choice] = []) {
        let shares = AccountShare.all(overview, spending: nil, choices: choices)
        func account(_ id: String?, named name: String) -> Account {
            let share = id.flatMap { id in shares.first { $0.id == id } }
            let listed = choices.lazy.compactMap(\.agent).first { $0.instanceId == id }?.account
            return Account(id: id, name: share?.name ?? listed ?? name, left: share?.left)
        }
        let ask = overview.askLife
        usual = ask.instanceId.map { account($0, named: Self.parts(ask.effective).account) }
        let said = overview.backup.map(Self.parts)
        self.account = said.map { account(overview.backupInstanceId, named: $0.account) }
        model = said?.model
        unused = Self.unused(ask, backup: overview.backupInstanceId)
    }

    private static func unused(_ ask: AIAccountsOverview.AskLife, backup: String?) -> Unused? {
        switch ask.setup {
        case .needed: return .noAccount
        case .paused: return .paused
        case .unknown: return .off
        case nil: break
        }
        guard let usual = ask.instanceId else { return .noAccount }
        if ask.source == .custom || ask.source == .handOver { return .ownAI }
        if usual == backup { return .sameAccount }
        let isFirst = backup == "claudeAgent" || backup == "codex" || backup == "pi"
        return ask.source == .inheritedSetup && !isFirst ? .fromSetup : nil
    }

    /// "Claude · Sonnet (weekly limit until Friday)" as its account and its model.
    private static func parts(_ words: String) -> (account: String, model: String?) {
        let parts = words.components(separatedBy: " · ")
        let model = parts.dropFirst().joined(separator: " · ")
        let bare =
            model.contains(" limit") ? model.components(separatedBy: " (").dropLast().joined(separator: " (") : model
        return (parts[0], bare.isEmpty ? nil : bare)
    }

    /// The picture in one sentence.
    public var spoken: String {
        guard unused == nil, let account else { return "Nobody takes over" }
        return "\(account.name) takes over from \(usual?.name ?? "your usual AI")"
    }

    public var sentence: String {
        let who = usual?.name ?? "your usual AI"
        let waits = "When \(who) is used up, Ask Life waits until it resets."
        switch unused {
        case .paused: return "Automatic work is off, so nobody takes over."
        case .off: return "Ask Life is off, so nobody takes over."
        case .noAccount: return "Ask Life has no AI yet, so nobody takes over."
        case .ownAI: return "Ask Life has an AI of its own, so it waits when \(who) is used up."
        case .fromSetup where account != nil:
            return
                "\(waits) Only your primary Claude, ChatGPT or OpenRouter account can take over until you choose an Agent AI."
        case .sameAccount: return "\(waits) Your backup is on the same account."
        case .fromSetup, nil:
            guard let account else { return waits }
            return "When \(who) is used up, Ask Life carries on with \(account.name)."
        }
    }

    /// What else he should know: his agents never move.
    public static let others = "Your other agents and memory don’t use the backup."

    /// "88% left on ChatGPT now."
    public var room: String? {
        guard let account else { return nil }
        if account.isUsedUp { return "\(account.name) is used up\(usual?.isUsedUp == true ? " too" : "") right now." }
        guard let left = account.left else { return "Life can’t see how much is left on \(account.name)." }
        return "\(AccountShare.percent(left))% left on \(account.name) now."
    }
}
