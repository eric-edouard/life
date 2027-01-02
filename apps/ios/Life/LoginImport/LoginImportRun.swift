import Foundation
import LifeUI
import MacLink
import SwiftUI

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

/// Reads at most `maxBytes + 1` bytes from a user-selected file URL so oversized files never fill memory.
nonisolated func readBoundedImportFile(at url: URL) throws -> Data {
    let didAccess = url.startAccessingSecurityScopedResource()
    defer { if didAccess { url.stopAccessingSecurityScopedResource() } }
    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() }
    return try handle.read(upToCount: LoginImport.maxBytes + 1) ?? Data()
}

/// "2 logins and 1 card", leaving out what there is none of.
func loginsAndCards(_ logins: Int, _ cards: Int) -> String {
    let parts = [(logins, "login"), (cards, "card")].filter { $0.0 > 0 }
        .map { "\($0.0) \($0.1)\($0.0 == 1 ? "" : "s")" }
    return parts.isEmpty ? "0 logins" : parts.joined(separator: " and ")
}

/// One import, from the moment logins and cards arrive to what was saved. Nothing is written before he taps Save.
@MainActor @Observable final class LoginImportRun {
    enum Origin {
        /// Another app sent them: iOS's token reads them once.
        case transfer(UUID)
        case file(URL)
    }

    enum Stage {
        case reading
        case review(ImportParseResult)
        case failed(String)
        case done(logins: ImportBatchResult, cards: ImportBatchResult)
    }

    let origin: Origin
    private(set) var stage = Stage.reading
    private(set) var isSaving = false
    var selected: Set<String> = []
    var selectedCards: Set<Int> = []
    private var hasBegun = false

    init(_ origin: Origin) { self.origin = origin }

    var isFile: Bool { if case .file = origin { true } else { false } }

    func read() async {
        guard !hasBegun else { return }
        hasBegun = true
        do {
            let parsed: ImportParseResult
            switch origin {
            case .transfer(let token): parsed = try await readLoginTransfer(token)
            case .file(let url): parsed = try await Self.parse(url)
            }
            if parsed.candidates.isEmpty, parsed.cards.isEmpty {
                stage = .failed(
                    isFile
                        ? parsed.truncated
                            ? "That file is too large to import." : "No website logins were found in that file."
                        : "None of what arrived was a website login or a valid card.")
                return
            }
            // He picked them in the other app a moment ago; a file holds whatever it holds.
            if !isFile {
                selected = Set(parsed.candidates.map(\.id))
                selectedCards = Set(parsed.cards.indices)
            }
            stage = .review(parsed)
        } catch {
            stage = .failed(
                isFile
                    ? "Life couldn’t read that file." : "Nothing arrived. Send them from the other app again.")
        }
    }

    func save(into logins: SavedLogins, _ cards: SavedCards) async {
        guard case .review(let parsed) = stage, !isSaving else { return }
        isSaving = true
        let savedLogins = await logins.importBatch(
            parsed.candidates.filter { selected.contains($0.id) },
            reason: "Save imported logins on this \(DestinationCopy.device)")
        let picked = parsed.cards.indices.filter { selectedCards.contains($0) }.map { parsed.cards[$0] }
        // Adding a card asks no Face ID of its own: his Cancel on the logins' stops the cards too.
        let savedCards =
            savedLogins.failed == 0
            ? await cards.add(picked) : ImportBatchResult(saved: 0, updated: 0, skipped: 0, failed: picked.count)
        isSaving = false
        stage = .done(logins: savedLogins, cards: savedCards)
    }

    @concurrent nonisolated private static func parse(_ url: URL) async throws -> ImportParseResult {
        LoginImport.parseGooglePasswordCsv(try readBoundedImportFile(at: url))
    }
}

/// What an import did, in words.
func loginImportSummary(_ logins: ImportBatchResult, _ cards: ImportBatchResult, isFile: Bool, device: String) -> (
    title: String, detail: String
) {
    let written = logins.saved + logins.updated + cards.saved
    let (skipped, failed) = (logins.skipped + cards.skipped, logins.failed + cards.failed)
    let title =
        switch (written, failed) {
        case (0, 0):
            skipped == 1 ? "Life already has this \(cards.skipped == 1 ? "card" : "login")" : "Life already has them"
        case (0, _): "Nothing was saved"
        default: "\(loginsAndCards(logins.saved + logins.updated, cards.saved)) saved on this \(device)"
        }
    var parts: [String] = []
    if written > 0 {
        parts.append(
            cards.saved == 0
                ? "Life hasn’t signed in anywhere. It asks you first."
                : "Life hasn’t used any of it. It asks you first.")
    }
    if logins.updated > 0 {
        parts.append(logins.updated == 1 ? "1 had a newer password." : "\(logins.updated) had a newer password.")
    }
    if skipped > 0, written > 0 {
        parts.append(skipped == 1 ? "1 was already here." : "\(skipped) were already here.")
    }
    if failed > 0 {
        parts.append(
            "\(failed) couldn’t be saved."
                + (written == 0 ? " Check that a passcode is set on this \(device)." : ""))
    }
    if isFile { parts.append("Delete the file now: anyone who opens it can read your passwords.") }
    return (title, parts.joined(separator: " "))
}

extension OutsideThreadDoor {
    /// Logins arrived: their page takes the place of the guide that brought them.
    func openLoginImport(_ origin: LoginImportRun.Origin) {
        closeLoginPages()
        self.open(.loginImport(LoginImportRun(origin)), zoom: .system)
    }
}
