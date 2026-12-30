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
func readBoundedImportFile(at url: URL) throws -> Data {
    let didAccess = url.startAccessingSecurityScopedResource()
    defer { if didAccess { url.stopAccessingSecurityScopedResource() } }
    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() }
    return try handle.read(upToCount: LoginImport.maxBytes + 1) ?? Data()
}

/// Optional onboarding step right after Recording privacy (Proposal A, owner ruling of 30 Dec 2026):
/// offers local password import into the device's protected `SavedLogins` store, with Not now and Settings return.
struct DayLoginsPage: View {
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @Environment(LifeStore.self) private var life
    @State private var showsPicker = false
    @State private var parseResult: ImportParseResult?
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
                    showsPicker = true
                }
                DayQuiet(title: "Not now") { leave(.later) }
            }
        }
        .fileImporter(isPresented: $showsPicker, allowedContentTypes: [.commaSeparatedText]) { result in
            handlePickedFile(result)
        }
        .sheet(isPresented: Binding(get: { parseResult != nil }, set: { if !$0 { parseResult = nil } })) {
            if let parsed = parseResult {
                LoginImportReviewSheet(parsed: parsed) { outcome in
                    parseResult = nil
                    batchResult = outcome
                }
            }
        }
    }

    private var savedCount: Int {
        (batchResult?.saved ?? 0) + (batchResult?.updated ?? 0)
    }

    private var title: String {
        if let outcome = batchResult {
            let written = outcome.saved + outcome.updated
            if written == 0 { return "Nothing was saved" }
            return written == 1
                ? "1 login saved on this \(DestinationCopy.device)"
                : "\(written) logins saved on this \(DestinationCopy.device)"
        }
        return isLit ? "Your logins are ready" : "Bring your logins"
    }

    private var lead: String {
        if let outcome = batchResult {
            let written = outcome.saved + outcome.updated
            var parts: [String] = []
            if written > 0 {
                parts.append("Life hasn’t signed in anywhere.")
            }
            if outcome.failed > 0 {
                parts.append("\(outcome.failed) couldn’t be saved.")
            }
            if outcome.skipped > 0 {
                parts.append("\(outcome.skipped) already saved.")
            }
            return parts.isEmpty ? "You can import logins anytime in Settings." : parts.joined(separator: " ")
        }
        return isLit
            ? "Life asks before it signs in."
            : "Save a copy on this \(DestinationCopy.device). You choose when Life signs in."
    }

    private func handlePickedFile(_ result: Result<URL, Error>) {
        switch result {
        case .failure:
            return
        case .success(let url):
            do {
                let data = try readBoundedImportFile(at: url)
                let parsed = LoginImport.parseGooglePasswordCsv(data)
                if parsed.candidates.isEmpty {
                    readError =
                        parsed.truncated
                        ? "That file is too large to import."
                        : "No website logins were found in that file."
                    return
                }
                parseResult = parsed
            } catch {
                readError = "Life couldn’t read that file."
            }
        }
    }
}

/// Shared review sheet for onboarding and Settings -> Security -> Saved logins.
/// Starts with zero logins selected, never displays passwords, masks accounts, and saves in one authenticated batch.
struct LoginImportReviewSheet: View {
    let parsed: ImportParseResult
    let onComplete: (ImportBatchResult) -> Void

    @Environment(LifeStore.self) private var life
    @Environment(\.dismiss) private var dismiss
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

    private var selectedCandidates: [ImportCandidate] {
        parsed.candidates.filter { selectedIds.contains($0.id) }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: Metrics.Spacing.m) {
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
                    Button(selectedIds.count == filtered.count && !filtered.isEmpty ? "Clear" : "Select all") {
                        if selectedIds.count == filtered.count && !filtered.isEmpty {
                            selectedIds.subtract(filtered.map(\.id))
                        } else {
                            selectedIds.formUnion(filtered.map(\.id))
                        }
                    }
                    .font(.subheadline.weight(.medium))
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
                            VStack(alignment: .leading, spacing: 2) {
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
                    }
                    .buttonStyle(.plain)
                }
                .listStyle(.plain)
            }
            .navigationTitle("Which logins should Life keep?")
            .searchable(text: $query, prompt: "Search sites")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(isSaving)
                }
            }
            .safeAreaInset(edge: .bottom) {
                Button(saveTitle) { save() }
                    .buttonStyle(.pill(.filled))
                    .disabled(selectedCandidates.isEmpty || isSaving)
                    .padding(.horizontal, Metrics.gutter)
                    .padding(.vertical, Metrics.Spacing.m)
            }
        }
    }

    private var saveTitle: String {
        if isSaving { return "Saving…" }
        let n = selectedCandidates.count
        return n == 1 ? "Save 1 login" : "Save \(n) logins"
    }

    private var excludedNote: String {
        var parts: [String] = []
        if parsed.rejected > 0 {
            parts.append("\(parsed.rejected) entries skipped. Passkeys stay in your password app.")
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
