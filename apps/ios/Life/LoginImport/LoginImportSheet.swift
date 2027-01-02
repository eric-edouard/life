import LifeUI
import LifeWire
import MacLink
import SwiftUI

/// The logins and cards that arrived, for him to look over before Life keeps any. Never a password or a card's number;
/// accounts are masked.
struct LoginImportSheet: View {
    @Bindable var run: LoginImportRun
    let savedLogins: SavedLogins
    let savedCards: SavedCards
    let onSaved: () -> Void
    let close: () -> Void
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase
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
                end(mark: .alert, color: Palette.flag, title: why, detail: "") {
                    if run.isFile {
                        Button("Choose another file", action: door.chooseLoginFile)
                            .accessibilityIdentifier("logins.chooseFile")
                    } else {
                        Button("Close", action: close).accessibilityIdentifier("logins.done")
                    }
                }
            case .review(let parsed): review(parsed)
            case .done(let logins, let cards):
                let words = loginImportSummary(logins, cards, isFile: run.isFile, device: DestinationCopy.device)
                end(mark: .tick, color: Palette.ok, title: words.title, detail: words.detail) {
                    Button("Done", action: close).accessibilityIdentifier("logins.done")
                }
            }
        }
        .presentationBackground(Palette.sheet)
        .interactiveDismissDisabled(run.isSaving)
        .task { await run.read() }
        .onChange(of: scenePhase) { if scenePhase == .active { run.recheckPasscode() } }
    }

    private func review(_ parsed: ImportParseResult) -> some View {
        let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let found = parsed.candidates.filter {
            words.isEmpty || $0.origin.text.localizedCaseInsensitiveContains(words)
                || $0.account.localizedCaseInsensitiveContains(words)
        }
        let cards = parsed.cards.indices.filter {
            words.isEmpty || parsed.cards[$0].face.name.localizedCaseInsensitiveContains(words)
        }
        let isAll =
            !(found.isEmpty && cards.isEmpty) && found.allSatisfy { run.selected.contains($0.id) }
            && run.selectedCards.isSuperset(of: cards)
        let count = parsed.candidates.count + parsed.cards.count
        return LazyVStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text(note(parsed)).font(.onboardingLead).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                if count > Self.searchFrom {
                    TextField("Search", text: $query)
                        .font(.titleLight).autocorrectionDisabled().textInputAutocapitalization(.never)
                }
                Spacer(minLength: 0)
                QuietChip(title: isAll ? "Deselect all" : "Select all") {
                    if isAll {
                        run.selected.subtract(found.map(\.id))
                        run.selectedCards.subtract(cards)
                    } else {
                        run.selected.formUnion(found.map(\.id))
                        run.selectedCards.formUnion(cards)
                    }
                }
            }
            ForEach(cards, id: \.self) { index in cardRow(index, parsed.cards) }
            ForEach(found, id: \.id, content: row)
        }
        .disabled(run.isSaving)
        .sheetScroll {
            SheetHeader(
                title: "\(loginsAndCards(parsed.candidates.count, parsed.cards.count)) arrived", close: close)
        } buttons: {
            // Above Save, which keeps its place.
            VStack(spacing: Metrics.Spacing.s) {
                if let problem = run.problem {
                    Text(problem).font(.line).foregroundStyle(Palette.flag).multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("logins.problem")
                        .appears(Motion.fade)
                }
                Button("Save \(loginsAndCards(run.selected.count, run.selectedCards.count))", action: save)
                    .buttonStyle(.pill(.filled, isBusy: run.isSaving))
                    .disabled(run.selected.isEmpty && run.selectedCards.isEmpty || run.isSaving)
                    .accessibilityIdentifier("logins.save")
            }
            .frame(maxWidth: .infinity)
        }
        .fittedSheet(expands: true)
    }

    private func row(_ login: ImportCandidate) -> some View {
        let isSelected = run.selected.contains(login.id)
        return choice(login.origin.text, maskImportAccount(login.account), isSelected: isSelected) {
            if isSelected { run.selected.remove(login.id) } else { run.selected.insert(login.id) }
        } mark: {
            ProductTile(product: KnownProduct(host: login.origin.host), name: login.origin.text)
        }
    }

    private func cardRow(_ card: Int, _ cards: [PaymentCard]) -> some View {
        let face = cards[card].face
        let matches = cards.indices.filter { cards[$0].face == face }
        let suffix = matches.count > 1 ? " · Card \((matches.firstIndex(of: card) ?? 0) + 1)" : ""
        let isSelected = run.selectedCards.contains(card)
        return choice(face.name + suffix, face.expires, isSelected: isSelected) {
            if isSelected { run.selectedCards.remove(card) } else { run.selectedCards.insert(card) }
        } mark: {
            Glyph(.card, size: 22).foregroundStyle(Palette.fg).frame(width: Metrics.Settings.rowTile)
                .accessibilityHidden(true)
        }
    }

    private func choice(
        _ title: String, _ detail: String, isSelected: Bool, toggle: @escaping () -> Void,
        @ViewBuilder mark: () -> some View
    ) -> some View {
        let mark = mark()
        return Button(action: toggle) {
            HStack(spacing: Metrics.Spacing.m) {
                mark
                SettingsRowWords(title: title, detail: detail, isFlagged: false)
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

    private func end(
        mark: Glyph.Mark, color: Color, title: String, detail: String, @ViewBuilder button: () -> some View
    ) -> some View {
        VStack(spacing: Metrics.Spacing.l) {
            Glyph(mark, size: 44).foregroundStyle(color).accessibilityHidden(true)
            Text(title).font(.onboardingTitle).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
            if !detail.isEmpty { Text(detail).font(.onboardingLead).foregroundStyle(Palette.muted) }
            button().buttonStyle(.pill(.filled))
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity)
        .sheetScroll { SheetHeader(close: close) }
        // The button is content, so the sheet's height counts it.
        .fittedSheet()
    }

    private func note(_ parsed: ImportParseResult) -> String {
        var parts = [run.isFile ? "Tap the ones Life should keep." : "Tap any you want to leave out."]
        if parsed.rejected > 0 {
            parts.append(
                parsed.rejected == 1
                    ? "1 other item stays behind: Life takes website logins and valid cards only."
                    : "\(parsed.rejected) other items stay behind: Life takes website logins and valid cards only.")
        }
        if parsed.truncated { parts.append("Only the first \(LoginImport.maxRows) fit in one go.") }
        return parts.joined(separator: " ")
    }

    private func save() {
        Task {
            if await run.save(into: savedLogins, savedCards) { onSaved() }
        }
    }
}
