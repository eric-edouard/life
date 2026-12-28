import Foundation
import Wire

/// `read_settings`' `nightlyReport` (`host/outputs/report-delivery.ts`): where alerts reach him, and how the nightly
/// report's email stands.
public struct NightlyReport: Decodable, Sendable, Equatable {
    /// A Google account he connected; without `canSend`, he signed in and left sending out.
    public struct Account: Decodable, Sendable, Equatable {
        public let address: String
        public let canSend: Bool

        public init(address: String, canSend: Bool) { (self.address, self.canSend) = (address, canSend) }
    }

    /// The last email to the account it goes to now.
    public struct Last: Decodable, Sendable, Equatable {
        /// `unsure`: Gmail never said whether it went.
        public enum State: String, UnknownTolerant, Sendable { case sent, failed, unsure, unknown }

        public let state: State
        public let at: Date
        public let needsSignIn: Bool?

        public init(state: State, at: Date, needsSignIn: Bool? = nil) {
            (self.state, self.at, self.needsSignIn) = (state, at, needsSignIn)
        }
    }

    public enum Place: String, UnknownTolerant, Sendable { case phone, computer, unknown }

    /// Nil while Google can't be read: never "none".
    public let accounts: [Account]?
    public let alertsOn: Place
    public let last: Last?

    public init(accounts: [Account]?, alertsOn: Place = .phone, last: Last? = nil) {
        (self.accounts, self.alertsOn, self.last) = (accounts, alertsOn, last)
    }

    /// One way to get it by email, and what a tap on it does.
    public struct Choice: Equatable, Sendable, Identifiable {
        public enum Act: Equatable, Sendable {
            case turnOn(String)
            /// He signs in with Google first, on this phone: `again` for an account already connected.
            case signIn(again: Bool)
            case nothing
        }

        public let id: String
        public let detail: String
        public let act: Act
        public let isChosen: Bool
    }

    /// Each account he can get it at; with `chosen`, the one it goes to now, always there.
    public func choices(chosen: String?) -> [Choice] {
        let isChosen = { (address: String) in address.caseInsensitiveCompare(chosen ?? "") == .orderedSame }
        guard let accounts else {
            return [
                Choice(
                    id: chosen ?? "", detail: chosen ?? "Google can’t be reached right now", act: .nothing,
                    isChosen: chosen != nil)
            ]
        }
        let held = accounts.map { account in
            let isNow = isChosen(account.address)
            // Google refused the last one, whatever permission it still lists.
            let isRefused = isNow && last?.needsSignIn == true
            return Choice(
                id: account.address,
                detail: account.canSend || isNow ? account.address : "\(account.address)\nAllow sending first",
                act: !account.canSend || isRefused ? .signIn(again: true) : isNow ? .nothing : .turnOn(account.address),
                isChosen: isNow)
        }
        if let chosen, !held.contains(where: \.isChosen) {
            return [Choice(id: chosen, detail: chosen, act: .signIn(again: true), isChosen: true)] + held
        }
        return held.isEmpty
            ? [Choice(id: "", detail: "Connect Google to get it by email", act: .signIn(again: false), isChosen: false)]
            : held
    }

    /// The account a sign-in just made ready for the choice he tapped: one that could not send in `before`, the one he named if
    /// he named one. Nil when it can't be told which, so nothing is turned on that he did not sign in.
    func newlyReady(for choice: Choice, since before: [Account]) -> String? {
        let ready = (accounts ?? []).filter { account in
            account.canSend && (choice.id.isEmpty || choice.id == account.address)
                && !before.contains { $0.address == account.address && $0.canSend }
        }
        return ready.count == 1 ? ready.first?.address : nil
    }

    /// What the email to `chosen` last did, said under it. `isFlagged`: it needs him.
    public func standing(chosen: String, now: Date = .now, calendar: Calendar = .current) -> (
        words: String, isFlagged: Bool
    ) {
        let isShort = choices(chosen: chosen).contains { $0.isChosen && $0.act == .signIn(again: true) }
        if isShort || last?.needsSignIn == true { return ("Google needs you to sign in again.", true) }
        guard let last else { return ("First one tomorrow morning", false) }
        switch last.state {
        case .sent: return ("Last sent \(Self.moment(last.at, now: now, calendar: calendar))", false)
        case .failed: return ("The last one couldn’t be sent. It is on your computer.", true)
        case .unsure: return ("The last one may not have arrived. It is on your computer.", false)
        case .unknown: return ("Unknown", false)
        }
    }

    private static func moment(_ at: Date, now: Date, calendar: Calendar) -> String {
        var time = Date.FormatStyle(date: .omitted, time: .shortened)
        time.timeZone = calendar.timeZone
        var day = Date.FormatStyle().day().month(.abbreviated)
        day.timeZone = calendar.timeZone
        let days = calendar.dateComponents(
            [.day], from: calendar.startOfDay(for: at), to: calendar.startOfDay(for: now)
        ).day
        let words = days == 0 ? "today" : days == 1 ? "yesterday" : at.formatted(day)
        return "\(words), \(at.formatted(time))"
    }

    /// His tap on a choice that needs a sign-in first, held until that sign-in closes; anything he taps since drops it.
    public struct WaitingTap: Sendable {
        private var tapped: (id: UUID, choice: Choice, before: [Account])?

        public init() {}

        /// The tap now held; nil with none.
        public var id: UUID? { tapped?.id }
        public mutating func hold(_ choice: Choice, over report: NightlyReport?) {
            tapped = (UUID(), choice, report?.accounts ?? [])
        }
        public mutating func drop() { tapped = nil }

        /// The account to turn on for the tap `id`, asked once, after the read that follows its sign-in; nil when none became
        /// ready. A tap held since is left for its own read.
        public mutating func take(_ id: UUID?, _ report: NightlyReport?) -> String? {
            guard let held = tapped, held.id == id else { return nil }
            tapped = nil
            return report?.newlyReady(for: held.choice, since: held.before)
        }
    }
}
