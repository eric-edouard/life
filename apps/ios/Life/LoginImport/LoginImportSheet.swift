import LifeUI
import LifeWire
import MacLink
import SwiftUI

/// The logins that arrived, for him to look over before Life keeps any. Never a password; accounts are masked.
struct LoginImportSheet: View {
    @Bindable var run: LoginImportRun
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @State private var query = ""
    /// Fewer than this fit on one screen.
    private static let searchFrom = 8

    var body: some View {
        Group {
            switch run.stage {
            case .reading:
                PageLoading().frame(maxWidth: .infinity, minHeight: Metrics.Day.picture)
                    .sheetScroll { SheetHeader(close: close) }
                    .fittedSheet()
            case .failed(let why):
                end(mark: .alert, color: Palette.flag, title: why, detail: "", button: "Close")
            case .review(let parsed): review(parsed)
            case .done(let outcome):
                let words = loginImportSummary(outcome, isFile: run.isFile, device: DestinationCopy.device)
                let isKept = outcome.failed == 0 || outcome.saved + outcome.updated > 0
                end(
                    mark: isKept ? .tick : .alert, color: isKept ? Palette.ok : Palette.flag, title: words.title,
                    detail: words.detail, button: "Done")
            }
        }
        .presentationBackground(Palette.sheet)
        .interactiveDismissDisabled(run.isSaving)
        .task { await run.read() }
    }

    private func review(_ parsed: ImportParseResult) -> some View {
        let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let found = parsed.candidates.filter {
            words.isEmpty || $0.origin.text.localizedCaseInsensitiveContains(words)
                || $0.account.localizedCaseInsensitiveContains(words)
        }
        let isAll = !found.isEmpty && found.allSatisfy { run.selected.contains($0.id) }
        let count = parsed.candidates.count
        return LazyVStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text(note(parsed)).font(.onboardingLead).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                if count > Self.searchFrom {
                    TextField("Search sites", text: $query)
                        .font(.titleLight).autocorrectionDisabled().textInputAutocapitalization(.never)
                }
                Spacer(minLength: 0)
                QuietChip(title: isAll ? "Deselect all" : "Select all") {
                    if isAll {
                        run.selected.subtract(found.map(\.id))
                    } else {
                        run.selected.formUnion(found.map(\.id))
                    }
                }
            }
            ForEach(found, id: \.id, content: row)
        }
        .disabled(run.isSaving)
        .sheetScroll {
            SheetHeader(title: count == 1 ? "1 login arrived" : "\(count) logins arrived", close: close)
        } buttons: {
            Button(run.selected.count == 1 ? "Save 1 login" : "Save \(run.selected.count) logins", action: save)
                .buttonStyle(.pill(.filled, isBusy: run.isSaving))
                .disabled(run.selected.isEmpty || run.isSaving)
                .accessibilityIdentifier("logins.save")
        }
        .fittedSheet(expands: true)
    }

    private func row(_ login: ImportCandidate) -> some View {
        let isSelected = run.selected.contains(login.id)
        return Button {
            if isSelected { run.selected.remove(login.id) } else { run.selected.insert(login.id) }
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                ProductTile(product: KnownProduct(host: login.origin.host), name: login.origin.text)
                SettingsRowWords(title: login.origin.text, detail: maskImportAccount(login.account), isFlagged: false)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Glyph(.tick, size: 14).foregroundStyle(isSelected ? Palette.bg : .clear)
                    .frame(width: Metrics.Question.mark, height: Metrics.Question.mark)
                    .background(isSelected ? Palette.ok : Palette.tint, in: .circle)
                    .accessibilityHidden(true)
            }
            .privacySensitive()
            .frame(minHeight: Metrics.listRow)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func end(mark: Glyph.Mark, color: Color, title: String, detail: String, button: String) -> some View {
        VStack(spacing: Metrics.Spacing.l) {
            Glyph(mark, size: 44).foregroundStyle(color).accessibilityHidden(true)
            Text(title).font(.onboardingTitle).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
            if !detail.isEmpty { Text(detail).font(.onboardingLead).foregroundStyle(Palette.muted) }
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity)
        .sheetScroll {
            SheetHeader(close: close)
        } buttons: {
            Button(button, action: close).buttonStyle(.pill(.filled)).accessibilityIdentifier("logins.done")
        }
        // Each stage measures its own scroll: one measure kept across them leaves the next cut off.
        .fittedSheet()
    }

    private func note(_ parsed: ImportParseResult) -> String {
        var parts = [run.isFile ? "Tap the ones Life should keep." : "Tap any you want to leave out."]
        if parsed.rejected > 0 {
            parts.append(
                parsed.rejected == 1
                    ? "1 other item stays behind: Life takes website logins only."
                    : "\(parsed.rejected) other items stay behind: Life takes website logins only.")
        }
        if parsed.truncated { parts.append("Only the first \(LoginImport.maxRows) fit in one go.") }
        return parts.joined(separator: " ")
    }

    private func save() {
        Task {
            await run.save(into: life.savedLogins)
            if case .done(let outcome) = run.stage, outcome.saved + outcome.updated > 0 { life.loginImports += 1 }
        }
    }
}
