import Foundation

/// One validated website login ready to be written into `SavedLogins`.
/// `description` never exposes `password`.
public struct ImportCandidate: Sendable, CustomStringConvertible {
    public let origin: SavedLogins.Origin
    public let account: String
    public let password: String

    public var id: String { "\(origin.text)|\(account)" }
    public var description: String { "ImportCandidate(\(origin.text), \(account))" }

    public init(origin: SavedLogins.Origin, account: String, password: String) {
        (self.origin, self.account, self.password) = (origin, account, password)
    }
}

/// How `SavedLogins.importBatch` handles an entry whose `(origin, account)` already exists on this device.
public enum ImportConflictPolicy: Sendable {
    /// Keep the existing saved login (default).
    case keepExisting
    /// Replace the existing saved login's password after device authentication.
    case replaceExisting
}

/// Outcome of parsing a password export file before saving.
public struct ImportParseResult: Sendable {
    public let candidates: [ImportCandidate]
    public let rejected: Int
    public let duplicates: Int
    public let truncated: Bool

    public init(candidates: [ImportCandidate], rejected: Int, duplicates: Int, truncated: Bool) {
        (self.candidates, self.rejected, self.duplicates, self.truncated) = (
            candidates, rejected, duplicates, truncated
        )
    }
}

/// Exact per-item counts returned by `SavedLogins.importBatch`.
public struct ImportBatchResult: Equatable, Sendable {
    public let saved: Int
    public let updated: Int
    public let skipped: Int
    public let failed: Int

    public init(saved: Int, updated: Int, skipped: Int, failed: Int) {
        (self.saved, self.updated, self.skipped, self.failed) = (saved, updated, skipped, failed)
    }
}

/// Bounded local parser for Google Password Manager / Chrome CSV exports (`name,url,username,password,...`).
/// Rejects non-HTTPS origins, embedded URL credentials, oversized files/fields, and empty accounts or passwords.
public enum LoginImport {
    public static let maxBytes = 2 * 1024 * 1024
    public static let maxRows = 2_000
    public static let maxFieldChars = 1_024

    public static func parseGooglePasswordCsv(_ data: Data) -> ImportParseResult {
        guard !data.isEmpty, data.count <= maxBytes, var text = String(data: data, encoding: .utf8) else {
            return ImportParseResult(
                candidates: [], rejected: data.isEmpty ? 0 : 1, duplicates: 0, truncated: data.count > maxBytes)
        }
        if text.hasPrefix("\u{FEFF}") {
            text.removeFirst()
        }
        let rows = parseCsvRows(text, maxRows: maxRows + 1)
        guard let header = rows.first else {
            return ImportParseResult(candidates: [], rejected: 0, duplicates: 0, truncated: false)
        }
        let normalizedHeader = header.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
        guard
            let urlIndex = normalizedHeader.firstIndex(of: "url"),
            let userIndex = normalizedHeader.firstIndex(of: "username"),
            let passIndex = normalizedHeader.firstIndex(of: "password")
        else {
            return ImportParseResult(candidates: [], rejected: max(0, rows.count - 1), duplicates: 0, truncated: false)
        }

        let dataRows = rows.dropFirst()
        let truncated = dataRows.count > maxRows
        let boundedRows = dataRows.prefix(maxRows)

        var candidates: [ImportCandidate] = []
        var seen = Set<String>()
        var rejected = 0
        var duplicates = 0

        for row in boundedRows {
            if row.allSatisfy({ $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) {
                continue
            }
            guard urlIndex < row.count, userIndex < row.count, passIndex < row.count else {
                rejected += 1
                continue
            }
            let rawUrl = row[urlIndex].trimmingCharacters(in: .whitespacesAndNewlines)
            let account = row[userIndex].trimmingCharacters(in: .whitespacesAndNewlines)
            let password = row[passIndex]
            guard
                !rawUrl.isEmpty, rawUrl.count <= maxFieldChars,
                !account.isEmpty, account.count <= maxFieldChars,
                !password.isEmpty, password.count <= maxFieldChars,
                let url = URL(string: rawUrl),
                url.user == nil, url.password == nil,
                let origin = SavedLogins.Origin(url)
            else {
                rejected += 1
                continue
            }
            let candidate = ImportCandidate(origin: origin, account: account, password: password)
            if seen.insert(candidate.id).inserted {
                candidates.append(candidate)
            } else {
                duplicates += 1
            }
        }

        return ImportParseResult(
            candidates: candidates, rejected: rejected, duplicates: duplicates, truncated: truncated)
    }

    private static func parseCsvRows(_ text: String, maxRows: Int) -> [[String]] {
        var rows: [[String]] = []
        var row: [String] = []
        var field = ""
        var inQuotes = false
        var index = text.startIndex

        while index < text.endIndex {
            let ch = text[index]
            let nextIndex = text.index(after: index)
            if inQuotes {
                if ch == "\"" {
                    if nextIndex < text.endIndex, text[nextIndex] == "\"" {
                        field.append("\"")
                        index = text.index(after: nextIndex)
                        continue
                    }
                    inQuotes = false
                } else {
                    field.append(ch)
                }
            } else {
                switch ch {
                case "\"":
                    if field.isEmpty {
                        inQuotes = true
                    } else {
                        field.append(ch)
                    }
                case ",":
                    row.append(field)
                    field = ""
                case "\r":
                    if nextIndex < text.endIndex, text[nextIndex] == "\n" {
                        index = nextIndex
                    }
                    row.append(field)
                    field = ""
                    rows.append(row)
                    row = []
                    if rows.count > maxRows { return rows }
                case "\n":
                    row.append(field)
                    field = ""
                    rows.append(row)
                    row = []
                    if rows.count > maxRows { return rows }
                default:
                    field.append(ch)
                }
            }
            index = text.index(after: index)
        }
        if !field.isEmpty || !row.isEmpty {
            row.append(field)
            rows.append(row)
        }
        return rows
    }
}
