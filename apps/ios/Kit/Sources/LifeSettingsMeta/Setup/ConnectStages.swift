import Foundation
import LifeWire
import LifeNavigation

/// The line between two things he connects, as their picture draws it.
public enum ConnectLink: Hashable, Sendable {
    case apart, trying, joined
}

/// "Connect an app": an address, a code typed in the other app, then connected. Only the code's end is known here,
/// never the code.
public struct ConnectAppStage: Hashable, Sendable {
    public enum State: Hashable, Sendable {
        /// Only his computer reaches Life: no other app could find it.
        case noAddress
        case start, code, ranOut
        /// A newer code was made somewhere else, so this one no longer works.
        case replaced
        /// Too many wrong codes were typed, so this one no longer works.
        case wrongTries
        /// His computer says this very code was used.
        case connected
    }

    public let state: State

    /// How long a code works (`PAIRING_MS`, `host/http/oauth.ts`).
    public static let codeSeconds: TimeInterval = 5 * 60

    /// - Parameter codeEnds: when the code this phone asked for runs out; nil when it asked for none.
    public init(view: SettingsView, codeEnds: Date?, now: Date) {
        guard let codeEnds else {
            state = view.connectorAddress == nil ? .noAddress : .start
            return
        }
        /// How long after this phone's code another one ends; the same code within a second.
        func after(_ end: Date?) -> TimeInterval? { end.map { $0.timeIntervalSince(codeEnds) } }
        func isThisCode(_ end: Date?) -> Bool { after(end).map { abs($0) < 1 } ?? false }
        // A code another device used is not a new one of mine, so only an open or locked code replaces it.
        let ends = [view.openPairingExpiresAt, view.lockedPairingExpiresAt]
        state =
            if isThisCode(view.usedPairingExpiresAt) {
                .connected
            } else if ends.contains(where: { (after($0) ?? 0) >= 1 }) {
                .replaced
            } else if now >= codeEnds {
                .ranOut
            } else if isThisCode(view.lockedPairingExpiresAt) { .wrongTries } else { .code }
    }

    /// It can still change by itself, so it is read again.
    public var isWaiting: Bool { state == .code }

    public var link: ConnectLink {
        switch state {
        case .code: .trying
        case .connected: .joined
        case .noAddress, .start, .ranOut, .replaced, .wrongTries: .apart
        }
    }

    public var title: String {
        switch state {
        case .noAddress, .start: "Connect an app"
        case .code: "Now in the other app"
        case .ranOut: "The code ran out"
        case .replaced: "A newer code was made"
        case .wrongTries: "Too many wrong tries"
        case .connected: "Connected"
        }
    }

    public var lead: String {
        switch state {
        case .noAddress:
            "Apps like Claude and ChatGPT can use your memory. First Life needs a web address, so they can find it."
        case .start: "Apps like Claude and ChatGPT can then read your memory, change things and act for you."
        case .code: "Add Life as a connector with this address. Then type the code."
        // Never that nothing was connected: another device's code may have been used meanwhile.
        case .ranOut: "Codes work for 5 minutes."
        case .replaced: "Only the newest one works."
        case .wrongTries: "This code no longer works. Get a new one."
        case .connected: "It can read your memory, change things and act for you. Revoke it here at any time."
        }
    }

    public var lines: [FinishLine] {
        switch state {
        case .noAddress:
            [
                FinishLine("Get a web address", .now, note: "On your computer"),
                FinishLine("Add it in the other app", .next), FinishLine("Type a code there", .next),
            ]
        case .start:
            [
                FinishLine("Get a code here", .now), FinishLine("Add Life in the other app", .next),
                FinishLine("Type the code there", .next),
            ]
        case .code, .ranOut, .replaced, .wrongTries, .connected: []
        }
    }

    public var button: String {
        switch state {
        case .noAddress: "Get a web address"
        case .start: "Get a code"
        case .code, .ranOut, .replaced, .wrongTries: "Get a new code"
        case .connected: "Done"
        }
    }
}

/// "Connect 1Password": its tool on his computer, a token for one vault, then connected. The token itself never comes
/// here.
public struct OnePasswordStage: Hashable, Sendable {
    public enum State: Hashable, Sendable {
        case reading, unknown
        /// 1Password's tool isn't on his computer, or is too old.
        case noTool, toolTooOld
        case start, paste, checking, connected
    }

    /// What his computer says of 1Password.
    public struct Facts: Hashable, Sendable {
        public let isConnected, hasTool, isToolSupported: Bool
        public let vault: String?
        public let opVersion: String?
        public let isAutoSignIn: Bool
        public let isMac: Bool

        public init(
            isConnected: Bool, hasTool: Bool, isToolSupported: Bool, vault: String?,
            opVersion: String? = nil, isAutoSignIn: Bool = false, isMac: Bool = false
        ) {
            (self.isConnected, self.hasTool, self.isToolSupported, self.vault, self.opVersion) = (
                isConnected, hasTool, isToolSupported, vault, opVersion
            )
            self.isAutoSignIn = isAutoSignIn
            self.isMac = isMac
        }
    }

    public let state: State
    public let vault: String?
    public let opVersion: String?
    public let needsAttention: Bool
    private let isMac: Bool

    /// - Parameters:
    ///   - facts: nil while his computer hasn't said.
    ///   - hasToken: he said he has it, so its field shows.
    public init(facts: Facts?, isReading: Bool, hasToken: Bool, isChecking: Bool) {
        vault = facts?.vault
        opVersion = facts?.opVersion
        isMac = facts?.isMac == true
        needsAttention = facts.map { $0.isConnected && (!$0.hasTool || !$0.isToolSupported) } ?? false
        state =
            if isChecking { .checking } else if let facts {
                facts.isConnected
                    ? .connected
                    : !facts.hasTool ? .noTool : !facts.isToolSupported ? .toolTooOld : hasToken ? .paste : .start
            } else { isReading ? .reading : .unknown }
    }

    public var link: ConnectLink {
        switch state {
        case .checking: .trying
        case .connected: needsAttention ? .apart : .joined
        case .reading, .unknown, .noTool, .toolTooOld, .start, .paste: .apart
        }
    }

    public var title: String {
        switch state {
        case .reading, .unknown: "1Password"
        case .noTool: "One thing is missing"
        case .toolTooOld: "Update 1Password’s tool"
        case .start: "Connect 1Password"
        case .paste: "Paste the token"
        case .checking: "Checking the token"
        case .connected: needsAttention ? "1Password needs attention" : "1Password is connected"
        }
    }

    public var lead: String {
        switch state {
        case .reading: ""
        case .unknown: "Your computer isn’t answering."
        case .noTool: "Your computer needs 1Password’s command line tool first."
        case .toolTooOld:
            if let opVersion, !opVersion.isEmpty {
                "Your computer has op \(opVersion). Life needs 2.18 or later."
            } else {
                "Your computer needs op 2.18 or later."
            }
        case .start: "Life can sign in for you, and asks before it uses a login."
        case .paste:
            isMac ? "It is kept with Life on your computer." : "It is kept on your computer, never on this iPhone."
        case .checking: "Your computer asks 1Password."
        case .connected:
            if needsAttention {
                "The connection is still saved, but sign-ins won’t work until op 2.18 or later is on your computer."
            } else if let vault, !vault.isEmpty {
                "Life sees only the vault \(vault)."
            } else {
                "Life sees only the vault you gave it."
            }
        }
    }

    public var lines: [FinishLine] {
        switch state {
        case .noTool:
            [
                FinishLine("Install “op” 2.18 or later on your computer", .now),
                FinishLine("Come back here", .next),
            ]
        case .toolTooOld:
            [
                FinishLine("Update “op” to 2.18 or later on your computer", .now),
                FinishLine("Come back here", .next),
            ]
        case .start:
            [
                FinishLine("Put logins in a vault of their own", .now, note: "Personal and Private can’t be shared"),
                FinishLine("Make a service account that reads only it", .next, note: "In Developer, on 1password.com"),
                FinishLine("Paste its token here", .next),
            ]
        case .reading, .unknown, .paste, .checking, .connected: []
        }
    }

    /// Nil: there is nothing to tap.
    public var button: String? {
        switch state {
        case .reading: nil
        case .unknown: "Try again"
        case .noTool, .toolTooOld: "Check again"
        case .start: "I have the token"
        case .paste: "Connect"
        case .checking: "Checking"
        case .connected: needsAttention ? "Check again" : "Disconnect"
        }
    }
}

/// When the pairings of one app were last used, in words.
public enum AppUse {
    /// - Parameter ownClient: this phone's own pairing.
    public static func words(
        _ pairings: [PairedApp], ownClient: String?, now: Date, calendar: Calendar = .current
    ) -> String {
        let isThisPhone = ownClient != nil && pairings.contains { $0.client == ownClient }
        let use =
            isThisPhone ? "In use now" : words(pairings.compactMap(\.lastUsedAt).max(), now: now, calendar: calendar)
        return pairings.count > 1 ? "\(use). Paired \(pairings.count) times" : use
    }

    public static func words(_ last: Date?, now: Date, calendar: Calendar = .current) -> String {
        guard let last else { return "Last use unknown" }
        let days =
            calendar.dateComponents(
                [.day], from: calendar.startOfDay(for: last), to: calendar.startOfDay(for: now)
            ).day ?? 0
        let when =
            switch days {
            case ...0: "today"
            case 1: "yesterday"
            case ..<7: "\(days) days ago"
            default:
                calendar.isDate(last, equalTo: now, toGranularity: .month)
                    ? "this month"
                    : "in \(calendar.standaloneMonthSymbols[calendar.component(.month, from: last) - 1])"
            }
        return "Last used: \(when)"
    }

    /// Row title inside a connected app's sheet: marks this phone so he can't revoke it by mistake.
    public static func pairingTitle(_ app: PairedApp, in pairings: [PairedApp], ownClient: String?) -> String {
        if let ownClient, app.client == ownClient { return "This phone" }
        if pairings.count == 1 { return "Connected" }
        let others = pairings.filter { $0.client != ownClient }
        if others.count == 1 { return "Another pairing" }
        return "Pairing \((others.firstIndex(where: { $0.id == app.id }) ?? 0) + 1)"
    }

    /// Confirmation prompt when revoking a pairing.
    public static func revokePrompt(isThisPhone: Bool, isPhone: Bool = true) -> (title: String, message: String) {
        if isThisPhone {
            (
                "Revoke this phone?",
                "This phone loses Life right away. What’s on it stays until you tap Forget.",
            )
        } else if isPhone {
            (
                "Revoke this app?",
                "It loses access right away. What’s on it stays: tap Forget on that phone, or erase it.",
            )
        } else {
            (
                "Revoke this app?",
                "It loses access right away. Pairing it again takes a new code on your computer.",
            )
        }
    }
}
