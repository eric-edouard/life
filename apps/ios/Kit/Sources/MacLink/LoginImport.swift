import AuthenticationServices
import Foundation

/// One validated website login ready to be written into `SavedLogins`.
/// `description` never exposes `password`.
public struct ImportCandidate: Sendable, CustomStringConvertible {
    public let origin: SavedLogins.Origin
    public let account: String
    public let password: String
    /// When its password app last changed it, if it says.
    public let changedAt: Date?

    public var id: String { "\(origin.text)|\(account)" }
    public var description: String { "ImportCandidate(\(origin.text), \(account))" }

    public init(origin: SavedLogins.Origin, account: String, password: String, changedAt: Date? = nil) {
        (self.origin, self.account, self.password, self.changedAt) = (origin, account, password, changedAt)
    }

    /// Whether it takes the place of a login for the same site and account: only when both dates are known and its own
    /// is later. With a date missing, the one already held stays.
    func isNewer(than heldChangedAt: Date?) -> Bool {
        guard let changedAt, let heldChangedAt else { return false }
        return changedAt > heldChangedAt
    }
}

/// What a password export holds for Life, before saving. `rejected` counts what was left behind.
public struct ImportParseResult: Sendable {
    public let candidates: [ImportCandidate]
    public let cards: [PaymentCard]
    public let rejected: Int
    public let duplicates: Int
    public let truncated: Bool

    public init(
        candidates: [ImportCandidate], cards: [PaymentCard] = [], rejected: Int, duplicates: Int, truncated: Bool
    ) {
        (self.candidates, self.cards, self.rejected, self.duplicates, self.truncated) = (
            candidates, cards, rejected, duplicates, truncated
        )
    }
}

/// Why this device's Vault opened or kept nothing, when the system itself says. Any other failure proves no cause.
public enum VaultRefusal: Sendable { case cancelled, noPasscode }

/// Exact per-item counts returned by `SavedLogins.importBatch`.
public struct ImportBatchResult: Equatable, Sendable {
    public let saved: Int
    public let updated: Int
    public let skipped: Int
    public let failed: Int
    /// What stopped it, if known.
    public let refusal: VaultRefusal?

    public init(saved: Int, updated: Int, skipped: Int, failed: Int, refusal: VaultRefusal? = nil) {
        (self.saved, self.updated, self.skipped, self.failed) = (saved, updated, skipped, failed)
        self.refusal = refusal
    }
}

/// What one tap on Save did with his picks, and which of them are still to save.
public struct ImportSaveOutcome: Sendable {
    public let logins: ImportBatchResult
    public let cards: ImportBatchResult
    public let unsavedLogins: Set<String>
    public let unsavedCards: Set<Int>

    public var isComplete: Bool { unsavedLogins.isEmpty && unsavedCards.isEmpty }
}

extension ImportParseResult {
    /// Saves the picked logins (by id), then the picked cards (by place).
    @preconcurrency @MainActor public func save(
        logins pickedLogins: Set<String>, cards pickedCards: Set<Int>, into savedLogins: SavedLogins,
        _ savedCards: SavedCards, reason: String
    ) async -> ImportSaveOutcome {
        var (unsavedLogins, unsavedCards) = (pickedLogins, pickedCards)
        let logins = await savedLogins.importBatch(
            candidates.filter { pickedLogins.contains($0.id) }, reason: reason,
            settled: { unsavedLogins.remove($0.id) })
        let places = cards.indices.filter { pickedCards.contains($0) }
        // Adding a card asks no Face ID of its own: his Cancel on the logins' stops the cards too.
        let added =
            logins.failed == 0
            ? await savedCards.add(places.map { cards[$0] }, settled: { unsavedCards.remove(places[$0]) })
            : ImportBatchResult(saved: 0, updated: 0, skipped: 0, failed: places.count)
        return ImportSaveOutcome(
            logins: logins, cards: added, unsavedLogins: unsavedLogins, unsavedCards: unsavedCards)
    }
}

/// Reads website logins out of a password app's transfer (Apple's Credential Exchange) or its CSV file
/// (`url`, `username` and `password` columns: Apple Passwords, 1Password, Chrome). Both pass the same `Collector`.
public enum LoginImport {
    public static let maxBytes = 2 * 1024 * 1024
    public static let maxRows = 2_000
    public static let maxFieldChars = 1_024

    public static func parseGooglePasswordCsv(_ data: Data) -> ImportParseResult {
        guard !data.isEmpty, data.count <= maxBytes, var text = String(data: data, encoding: .utf8) else {
            return ImportParseResult(
                candidates: [], rejected: data.isEmpty ? 0 : 1, duplicates: 0, truncated: data.count > maxBytes)
        }
        if text.unicodeScalars.first == "\u{FEFF}" {
            text.unicodeScalars.removeFirst()
        }
        let parsed = parseCsvRows(text, maxRows: maxRows + 1)
        guard let header = parsed.rows.first else {
            return ImportParseResult(
                candidates: [], rejected: parsed.unterminated ? 1 : 0, duplicates: 0, truncated: false)
        }
        let normalizedHeader = header.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
        guard
            let urlIndex = normalizedHeader.firstIndex(of: "url"),
            let userIndex = normalizedHeader.firstIndex(of: "username"),
            let passIndex = normalizedHeader.firstIndex(of: "password")
        else {
            return ImportParseResult(
                candidates: [],
                rejected: max(0, parsed.rows.count - 1) + (parsed.unterminated ? 1 : 0),
                duplicates: 0,
                truncated: false)
        }

        let dataRows = parsed.rows.dropFirst()
        let truncated = dataRows.count > maxRows
        let boundedRows = dataRows.prefix(maxRows)

        var kept = Collector()
        kept.rejected = parsed.unterminated ? 1 : 0
        for row in boundedRows {
            if row.allSatisfy({ $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) {
                continue
            }
            guard
                urlIndex < row.count, userIndex < row.count, passIndex < row.count,
                let login = login(address: row[urlIndex], account: row[userIndex], password: row[passIndex])
            else {
                kept.rejected += 1
                continue
            }
            kept.add(login)
        }
        return kept.result(truncated: truncated)
    }

    /// What another password app sent: a login for each https site of an item, and its payment cards. Passkeys, codes,
    /// PINs and notes are never kept; an item that gives neither counts once as left behind.
    public static func parseTransfer(_ accounts: [ASImportableAccount], now: Date = .now) -> ImportParseResult {
        var kept = Collector()
        for item in accounts.lazy.flatMap(\.items) {
            var found: [ImportCandidate] = []
            for case .basicAuthentication(let basic) in item.credentials {
                for url in item.scope?.urls ?? [] {
                    guard
                        let login = login(
                            address: url.absoluteString, account: basic.userName?.value ?? "",
                            password: basic.password?.value ?? "")
                    else { continue }
                    // Two pages of one site are one login, not a duplicate.
                    if !found.contains(where: { $0.id == login.id }) { found.append(login) }
                }
            }
            let cards = item.credentials.compactMap { credential in
                if case .creditCard(let sent) = credential { card(sent, now: now) } else { nil }
            }
            if found.isEmpty, cards.isEmpty { kept.rejected += 1 }
            for card in cards {
                guard kept.count < maxRows else { return kept.result(truncated: true) }
                kept.add(card)
            }
            for login in found {
                guard kept.count < maxRows else { return kept.result(truncated: true) }
                kept.add(login)
            }
        }
        return kept.result(truncated: false)
    }

    private static func card(_ sent: ASImportableCredential.CreditCard, now: Date) -> PaymentCard? {
        guard let expiry = PaymentCard.Expiry(text: sent.expiryDate?.value ?? "") else { return nil }
        return PaymentCard(
            number: sent.number?.value ?? "", holder: sent.fullName?.value ?? "", expiry: expiry,
            code: sent.verificationNumber?.value, now: now)
    }

    /// Checks a typed or imported website address: bare hosts become `https://`, `http://` and embedded credentials are
    /// refused, and length is bounded to `maxFieldChars`.
    public static func origin(of address: String) -> SavedLogins.Origin? {
        var address = address.trimmingCharacters(in: .whitespacesAndNewlines)
        if !address.contains("://"), address.contains("."), !address.contains(where: \.isWhitespace) {
            address = "https://\(address)"
        }
        guard
            address.count <= maxFieldChars,
            let url = URL(string: address), url.user == nil, url.password == nil
        else { return nil }
        return SavedLogins.Origin(url)
    }

    /// One login Life may keep: an https site, an account and a password, each within bounds. An address without a
    /// scheme is https. The password is kept exactly as sent.
    public static func login(address: String, account: String, password: String, changedAt: Date? = nil)
        -> ImportCandidate?
    {
        let account = account.trimmingCharacters(in: .whitespacesAndNewlines)
        guard
            let origin = origin(of: address),
            !account.isEmpty, account.count <= maxFieldChars,
            !password.isEmpty, password.count <= maxFieldChars
        else { return nil }
        return ImportCandidate(origin: origin, account: account, password: password, changedAt: changedAt)
    }

    private struct Collector {
        private var candidates: [ImportCandidate] = []
        private var cards: [PaymentCard] = []
        private var places: [String: Int] = [:]
        private var duplicates = 0
        var rejected = 0
        var count: Int { candidates.count + cards.count }

        mutating func add(_ card: PaymentCard) {
            if cards.contains(where: { $0.number == card.number && $0.expiry == card.expiry }) {
                duplicates += 1
            } else {
                cards.append(card)
            }
        }

        mutating func add(_ login: ImportCandidate) {
            guard let place = places[login.id] else {
                places[login.id] = candidates.count
                candidates.append(login)
                return
            }
            duplicates += 1
            if login.isNewer(than: candidates[place].changedAt) { candidates[place] = login }
        }

        func result(truncated: Bool) -> ImportParseResult {
            ImportParseResult(
                candidates: candidates, cards: cards, rejected: rejected, duplicates: duplicates, truncated: truncated)
        }
    }

    /// Walks Unicode scalars (not `Character` grapheme clusters) so Windows `\r\n` and combining marks after
    /// delimiters/quotes are parsed accurately. Unclosed quotes at EOF are rejected rather than emitted.
    private static func parseCsvRows(_ text: String, maxRows: Int) -> (rows: [[String]], unterminated: Bool) {
        let scalars = text.unicodeScalars
        var rows: [[String]] = []
        var row: [String] = []
        var field = String.UnicodeScalarView()
        var inQuotes = false
        var index = scalars.startIndex

        while index < scalars.endIndex {
            let scalar = scalars[index]
            let nextIndex = scalars.index(after: index)
            if inQuotes {
                if scalar == "\"" {
                    if nextIndex < scalars.endIndex, scalars[nextIndex] == "\"" {
                        field.append("\"")
                        index = scalars.index(after: nextIndex)
                        continue
                    }
                    inQuotes = false
                } else {
                    field.append(scalar)
                }
            } else {
                switch scalar {
                case "\"":
                    if field.isEmpty {
                        inQuotes = true
                    } else {
                        field.append(scalar)
                    }
                case ",":
                    row.append(String(field))
                    field = String.UnicodeScalarView()
                case "\r":
                    if nextIndex < scalars.endIndex, scalars[nextIndex] == "\n" {
                        index = nextIndex
                    }
                    row.append(String(field))
                    field = String.UnicodeScalarView()
                    rows.append(row)
                    row = []
                    if rows.count > maxRows { return (rows, false) }
                case "\n":
                    row.append(String(field))
                    field = String.UnicodeScalarView()
                    rows.append(row)
                    row = []
                    if rows.count > maxRows { return (rows, false) }
                default:
                    field.append(scalar)
                }
            }
            index = scalars.index(after: index)
        }
        if inQuotes {
            return (rows, true)
        }
        if !field.isEmpty || !row.isEmpty {
            row.append(String(field))
            rows.append(row)
        }
        return (rows, false)
    }
}

/// Masks an account identifier for review lists while keeping enough context to recognize it.
func maskImportAccount(_ account: String) -> String {
    let trimmed = account.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return "" }
    if let at = trimmed.firstIndex(of: "@") {
        let local = trimmed[..<at]
        let domain = trimmed[at...]
        guard let first = local.first else { return String(domain) }
        return "\(first)•••\(domain)"
    }
    guard let first = trimmed.first, let last = trimmed.last else { return trimmed }
    return trimmed.count <= 2 ? "\(first)•••" : "\(first)•••\(last)"
}

/// Keep the same number as the owner narrows the search.
public func importAccountLabels(_ candidates: [ImportCandidate]) -> [String: String] {
    let groups = Dictionary(grouping: candidates) { $0.origin.text + "|" + maskImportAccount($0.account) }
    var labels: [String: String] = [:]
    for group in groups.values {
        for (index, login) in group.enumerated() {
            let suffix = group.count > 1 ? " · Account \(index + 1)" : ""
            labels[login.id] = maskImportAccount(login.account) + suffix
        }
    }
    return labels
}
