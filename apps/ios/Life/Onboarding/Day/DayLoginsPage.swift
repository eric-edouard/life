import LifeOnboarding
import LifeUI
import LifeWire
import MacLink
import SwiftUI
import UniformTypeIdentifiers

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

/// Shared honest outcome summary used by both onboarding and Settings -> Security -> Saved logins.
func loginImportSummary(_ outcome: ImportBatchResult, device: String) -> (title: String, detail: String) {
    let written = outcome.saved + outcome.updated
    let title: String =
        if written == 0 {
            "Nothing was saved"
        } else if written == 1 {
            "1 login saved on this \(device)"
        } else {
            "\(written) logins saved on this \(device)"
        }
    var parts: [String] = []
    if written > 0 {
        parts.append("Life hasn’t signed in anywhere. Delete the exported CSV file when you’re done.")
    }
    if outcome.failed > 0 {
        parts.append(
            written == 0
                ? "\(outcome.failed) couldn’t be saved. Check that a passcode is set on this \(device)."
                : "\(outcome.failed) couldn’t be saved.")
    }
    if outcome.skipped > 0 {
        parts.append("\(outcome.skipped) already saved.")
    }
    let detail = parts.isEmpty ? "You can import logins anytime in Settings." : parts.joined(separator: " ")
    return (title, detail)
}

/// Reads and parses a user-selected CSV file off the main actor without `Task.detached`.
@concurrent
nonisolated private func loadAndParseImportCsv(at url: URL) async throws -> ImportParseResult {
    let data = try readBoundedImportFile(at: url)
    return LoginImport.parseGooglePasswordCsv(data)
}

/// Opens the system CSV picker through `OutsideThreadDoor`, reads and parses off the main actor, and presents
/// `OutsideThread.loginImport` for review.
@MainActor
func openLoginImportPicker(
    door: OutsideThreadDoor,
    onError: @escaping @MainActor (String) -> Void,
    onComplete: @escaping @MainActor (ImportBatchResult) -> Void
) {
    door.open(
        .filesPicker(types: [.commaSeparatedText]) { result in
            guard case .success(let urls) = result, let url = urls.first else { return }
            Task {
                do {
                    let parsed = try await loadAndParseImportCsv(at: url)
                    if parsed.candidates.isEmpty {
                        onError(
                            parsed.truncated
                                ? "That file is too large to import."
                                : "No website logins were found in that file.")
                        return
                    }
                    door.open(.loginImport(parsed, onComplete: onComplete), zoom: .system)
                } catch {
                    onError("Life couldn’t read that file.")
                }
            }
        },
        zoom: .system)
}

/// Optional onboarding step right after Recording privacy (Proposal A, owner ruling of 30 Dec 2026):
/// offers local password import into the device's protected `SavedLogins` store, with Not now and Settings return.
struct DayLoginsPage: View {
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @Environment(OutsideThreadDoor.self) private var door
    @State private var batchResult: ImportBatchResult?
    @State private var readError: String?

    var body: some View {
        DayPage(title: title, lead: lead) {
            VStack(spacing: Metrics.Spacing.m) {
                Glyph(.key, size: 44)
                    .foregroundStyle(isLit || savedCount > 0 ? Palette.ok : Palette.fg)
                    .accessibilityHidden(true)
                if let readError {
                    Text(readError)
                        .font(.subheadline)
                        .foregroundStyle(Palette.flag)
                        .multilineTextAlignment(.center)
                } else if batchResult == nil, !isLit {
                    Text("Exported CSV files aren’t encrypted. Delete the file after importing.")
                        .font(.caption)
                        .foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.center)
                }
            }
            .padding(.horizontal, Metrics.Spacing.l)
        } foot: {
            if isLit || savedCount > 0 {
                DayButton(title: "Next") { leave(.next) }
            } else {
                DayButton(title: "Choose logins") {
                    readError = nil
                    openLoginImportPicker(
                        door: door,
                        onError: { readError = $0 },
                        onComplete: { batchResult = $0 })
                }
                DayQuiet(title: "Not now") { leave(.later) }
            }
        }
    }

    private var savedCount: Int {
        (batchResult?.saved ?? 0) + (batchResult?.updated ?? 0)
    }

    private var title: String {
        if let outcome = batchResult {
            return loginImportSummary(outcome, device: DestinationCopy.device).title
        }
        return isLit ? "Your logins are ready" : "Bring your logins"
    }

    private var lead: String {
        if let outcome = batchResult {
            return loginImportSummary(outcome, device: DestinationCopy.device).detail
        }
        return isLit
            ? "Life asks before it signs in."
            : "Save a copy on this \(DestinationCopy.device). You choose when Life signs in."
    }
}

/// Shared review sheet presented via `OutsideThread.loginImport` for onboarding and Settings -> Security -> Saved logins.
/// Starts with zero logins selected, never displays passwords, masks accounts, and saves in one authenticated batch.
struct LoginImportReviewSheet: View {
    let parsed: ImportParseResult
    let close: () -> Void
    let onComplete: (ImportBatchResult) -> Void

    @Environment(LifeStore.self) private var life
    @State private var query = ""
    @State private var selectedIds: Set<String> = []
    @State private var isSaving = false

    private var filtered: [ImportCandidate] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return parsed.candidates }
        return parsed.candidates.filter {
            $0.origin.text.lowercased().contains(q) || $0.account.lowercased().contains(q)
        }
    }

    private var allFilteredSelected: Bool {
        !filtered.isEmpty && filtered.allSatisfy { selectedIds.contains($0.id) }
    }

    private var selectedCandidates: [ImportCandidate] {
        parsed.candidates.filter { selectedIds.contains($0.id) }
    }

    var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            HStack {
                Text("Which logins should Life keep?")
                    .font(.headline)
                    .foregroundStyle(Palette.fg)
                Spacer()
                Button("Cancel", action: close)
                    .disabled(isSaving)
            }
            .padding(.horizontal, Metrics.gutter)
            .padding(.top, Metrics.Spacing.l)

            TextField("Search sites", text: $query)
                .textFieldStyle(.roundedBorder)
                .padding(.horizontal, Metrics.gutter)

            if parsed.rejected > 0 || parsed.truncated {
                Text(excludedNote)
                    .font(.caption)
                    .foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, Metrics.gutter)
            }

            HStack {
                Text("\(selectedIds.count) selected")
                    .font(.subheadline)
                    .foregroundStyle(Palette.muted)
                Spacer()
                Button(allFilteredSelected ? "Clear" : "Select all") {
                    if allFilteredSelected {
                        selectedIds.subtract(filtered.map(\.id))
                    } else {
                        selectedIds.formUnion(filtered.map(\.id))
                    }
                }
                .font(.subheadline.weight(.medium))
                .disabled(isSaving || filtered.isEmpty)
            }
            .padding(.horizontal, Metrics.gutter)

            List(filtered, id: \.id) { candidate in
                let isSelected = selectedIds.contains(candidate.id)
                Button {
                    if isSelected { selectedIds.remove(candidate.id) } else { selectedIds.insert(candidate.id) }
                } label: {
                    HStack(spacing: Metrics.Spacing.m) {
                        ProductTile(product: KnownProduct(host: candidate.origin.host), name: candidate.origin.text)
                            .privacySensitive()
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                            Text(candidate.origin.text)
                                .font(.body)
                                .foregroundStyle(Palette.fg)
                            Text(maskImportAccount(candidate.account))
                                .font(.caption)
                                .foregroundStyle(Palette.muted)
                        }
                        .privacySensitive()
                        Spacer()
                        ZStack {
                            Circle()
                                .fill(isSelected ? Palette.ok : Palette.tint)
                                .frame(width: 24, height: 24)
                            if isSelected {
                                Glyph(.tick, size: 14)
                                    .foregroundStyle(Palette.bg)
                            }
                        }
                        .accessibilityHidden(true)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .disabled(isSaving)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
            }
            .listStyle(.plain)

            Button(saveTitle) { save() }
                .buttonStyle(.pill(.filled))
                .disabled(selectedCandidates.isEmpty || isSaving)
                .padding(.horizontal, Metrics.gutter)
                .padding(.bottom, Metrics.Spacing.m)
        }
        .background(Palette.bg)
        .interactiveDismissDisabled(isSaving)
    }

    private var saveTitle: String {
        if isSaving { return "Saving…" }
        let n = selectedCandidates.count
        return n == 1 ? "Save 1 login" : "Save \(n) logins"
    }

    private var excludedNote: String {
        var parts: [String] = []
        if parsed.rejected > 0 {
            let word = parsed.rejected == 1 ? "entry" : "entries"
            parts.append("\(parsed.rejected) unsupported \(word) skipped.")
        }
        if parsed.truncated {
            parts.append("Only the first \(LoginImport.maxRows) rows were read.")
        }
        return parts.joined(separator: " ")
    }

    private func save() {
        guard !isSaving, !selectedCandidates.isEmpty else { return }
        isSaving = true
        let chosen = selectedCandidates
        Task {
            let outcome = await life.savedLogins.importBatch(
                chosen,
                conflictPolicy: .keepExisting,
                reason: "Save imported logins on this \(DestinationCopy.device)")
            isSaving = false
            onComplete(outcome)
        }
    }
}
