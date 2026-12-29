import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

// His profile in Settings: what Life calls him, who he is, his goals, what Life may keep and the languages he reads,
// from `read_settings`' `profile`, each change one `change_directory_entry` (his directory's one writer).

/// One of Profile's editors.
extension ProfilePart {
    var title: String {
        switch self {
        case .called: "Your name"
        case .about: "Who you are"
        case .goals: "Goals"
        case .mayKeep: "What Life may keep"
        case .languages: "Languages"
        }
    }

    /// Its value on Profile's row.
    func summary(_ profile: ProfileSummary) -> String? {
        switch self {
        case .called: profile.called
        case .about: profile.about
        case .goals: profile.goals.isEmpty ? nil : "\(profile.goals.count)"
        case .mayKeep: profile.mayKeep
        case .languages: profile.languages.joined(separator: ", ").nilIfEmpty
        }
    }
}

/// One editor of his profile.
struct ProfilePage: View {
    let part: ProfilePart
    @Environment(LifeReachability.self) private var reachability
    @Environment(ReadStore<SettingsView>.self) private var settings

    private var profile: ProfileSummary? { settings.value?.profile }

    var body: some View {
        Group {
            if let profile {
                switch part {
                case .called:
                    ProfileWordsEditor(
                        title: part.title, subtitle: "What Life calls you", prompt: "Your name",
                        hint: nil, initial: profile.called
                    ) { .called($0) }
                case .about:
                    ProfileWordsEditor(
                        title: part.title, subtitle: "In your own words", prompt: "A line or two about you",
                        hint: "For example: your work, where you live, who is at home.", initial: profile.about
                    ) { .about($0) }
                case .mayKeep:
                    ProfileWordsEditor(
                        title: part.title, subtitle: "In your own words", prompt: "Anything Life should not keep",
                        hint: "For example: health details, private notes, or nothing off-limits.",
                        initial: profile.mayKeep
                    ) { .mayKeep($0) }
                case .goals: GoalsEditor(goals: profile.goals)
                case .languages: LanguagesEditor(initial: profile.languages)
                }
            } else {
                SettingsPageScaffold(title: part.title, ask: .privacy) { ReadWait(state: settings[""]) }
            }
        }
        .disabled(reachability.isOutOfReach)
    }
}

/// Large, quiet own-words editor for Your name, Who you are, and What Life may keep.
private struct ProfileWordsEditor: View {
    let title: String
    let subtitle: String
    let prompt: String
    let hint: String?
    let initial: String?
    let change: (String) -> DirectoryEntryChange

    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var failure: String?
    @State private var isSaving = false
    @FocusState private var isWriting: Bool

    var body: some View {
        SettingsPageScaffold(title: title, question: subtitle) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                DictationField(
                    prompt: prompt, label: title, text: $text, axis: .vertical, focused: $isWriting,
                    recoveryTarget: "profile:\(title)"
                )
                .font(.settingsFigure).foregroundStyle(Palette.fg)
                .padding(.top, Metrics.Spacing.s)
                if let hint {
                    Text(hint).font(.body15).foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                SettingsFailure(text: failure)
            }
        }
        .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
            Button(GlanceCopy.save, action: save)
                .buttonStyle(.pill(.filled, isBusy: isSaving))
                .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isSaving)
                .padding(.horizontal, Metrics.gutter)
                .padding(.vertical, Metrics.Spacing.m)
        }
        .onAppear {
            text = initial ?? ""
            isWriting = true
        }
        .onChange(of: initial) { old, new in
            if text == old ?? "" { text = new ?? "" }
        }
    }

    private func save() {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        (isSaving, failure) = (true, nil)
        Task {
            failure = await settingsActions.changeDirectoryEntry(change(words))
            isSaving = false
            if failure == nil { dismiss() }
        }
    }
}

/// His goals in his order: tap to edit (or remove), drag to reorder, swipe to remove, plus "Add a goal".
private struct GoalsEditor: View {
    @State private var zoomScope = UUID()
    let goals: [ProfileSummary.Goal]
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var failure: String?

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text("Goals").font(.settingsTitle).foregroundStyle(Palette.fg)
                        .accessibilityAddTraits(.isHeader)
                    Text("Drag the most important to the top").font(.titleLight).foregroundStyle(Palette.muted)
                }
                .listRowInsets(
                    EdgeInsets(top: 0, leading: Metrics.gutter, bottom: Metrics.Spacing.l, trailing: Metrics.gutter)
                )
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
                if let failure {
                    SettingsFailure(text: failure)
                        .listRowInsets(
                            EdgeInsets(
                                top: 0, leading: Metrics.gutter, bottom: Metrics.Spacing.s, trailing: Metrics.gutter)
                        )
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }
            }
            Section {
                ForEach(Array(goals.enumerated()), id: \.element.id) { index, goal in
                    let goalSource = zoomID(zoomScope, "goal-\(goal.id)")
                    Button {
                        door?.openSettings(.goalEdit(goal.number), zoom: .from(goalSource))
                    } label: {
                        HStack(spacing: Metrics.Spacing.content) {
                            Text("\(index + 1)").font(.settingsFigure).foregroundStyle(Palette.muted)
                                .frame(width: Metrics.Settings.goalNumber, alignment: .leading)
                            Text(goal.text).font(.header).foregroundStyle(Palette.fg)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .fixedSize(horizontal: false, vertical: true)
                            GoalGrip()
                        }
                        .padding(.vertical, Metrics.Spacing.s)
                        .contentShape(.rect)
                    }
                    .buttonStyle(SpringPressStyle(pressedScale: 0.98))
                    .pageZoomSource(goalSource)
                    .listRowInsets(
                        EdgeInsets(
                            top: Metrics.Spacing.xs, leading: Metrics.gutter, bottom: Metrics.Spacing.xs,
                            trailing: Metrics.gutter)
                    )
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        Button(GlanceCopy.remove, role: .destructive) { confirmRemove(goal) }
                    }
                }
                .onMove(perform: move)
                let addGoalSource = zoomID(zoomScope, "addGoal")
                Button {
                    door?.openSettings(.goalEdit(nil), zoom: .from(addGoalSource))
                } label: {
                    HStack(spacing: Metrics.Spacing.content) {
                        Text("+").font(.settingsFigure).foregroundStyle(Palette.muted)
                            .frame(width: Metrics.Settings.goalNumber, alignment: .leading)
                        Text("Add a goal").font(.header).foregroundStyle(Palette.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.vertical, Metrics.Spacing.s)
                    .contentShape(.rect)
                }
                .buttonStyle(SpringPressStyle(pressedScale: 0.98))
                .pageZoomSource(addGoalSource)
                .listRowInsets(
                    EdgeInsets(
                        top: Metrics.Spacing.xs, leading: Metrics.gutter, bottom: Metrics.Spacing.xs,
                        trailing: Metrics.gutter)
                )
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Palette.bg)
        .navigationTitle("Goals")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func move(from source: IndexSet, to destination: Int) {
        var reordered = goals
        reordered.move(fromOffsets: source, toOffset: destination)
        let order = reordered.map(\.number)
        guard order != goals.map(\.number) else { return }
        let moved = source.first.map { goals[$0].text } ?? "goal"
        let shown = goals.sorted { $0.number < $1.number }.map(\.text)
        write(.reorderGoals(order, goalsShown: shown, said: "Reorder: \(moved)"))
    }

    private func confirmRemove(_ goal: ProfileSummary.Goal) {
        door?.open(
            .confirm(
                .init(
                    title: "Remove this goal?", message: "Life stops steering toward this goal.",
                    action: GlanceCopy.remove, isDestructive: true
                ) { write(.removeGoal(goal)) }), zoom: .system)
    }

    private func write(_ change: DirectoryEntryChange) {
        failure = nil
        Task { failure = await settingsActions.changeDirectoryEntry(change) }
    }
}

/// Two quiet horizontal bars signaling drag-to-reorder.
private struct GoalGrip: View {
    var body: some View {
        Canvas { context, size in
            context.line([CGPoint(x: 1, y: 2), CGPoint(x: size.width - 1, y: 2)], width: 2, Palette.muted)
            context.line(
                [CGPoint(x: 1, y: size.height - 2), CGPoint(x: size.width - 1, y: size.height - 2)], width: 2,
                Palette.muted)
        }
        .frame(width: Metrics.pie, height: Metrics.pieSmall)
        .opacity(Metrics.Opacity.notSent)
        .accessibilityHidden(true)
    }
}

/// Route wrapper for editing or adding a goal.
struct GoalEditRoute: View {
    let number: Int?
    @Environment(ReadStore<SettingsView>.self) private var settings

    var body: some View {
        let goal = number.flatMap { num in settings.value?.profile?.goals.first { $0.number == num } }
        GoalEditPage(goal: goal)
    }
}

/// Edit or add one goal, including goal removal right inside the edit view.
private struct GoalEditPage: View {
    let goal: ProfileSummary.Goal?
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var failure: String?
    @State private var isSaving = false
    @FocusState private var isWriting: Bool

    var body: some View {
        SettingsPageScaffold(title: goal == nil ? "Add a goal" : "Goal", question: "In your own words") {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                DictationField(
                    prompt: "What are you working towards?", label: "Goal", text: $text, axis: .vertical,
                    focused: $isWriting, recoveryTarget: "goal:\(goal.map { String($0.number) } ?? "new")"
                )
                .font(.settingsFigure).foregroundStyle(Palette.fg)
                .padding(.top, Metrics.Spacing.s)
                SettingsFailure(text: failure)
            }
        }
        .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
            VStack(spacing: Metrics.Spacing.s) {
                Button(GlanceCopy.save, action: save)
                    .buttonStyle(.pill(.filled, isBusy: isSaving))
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isSaving)
                if let goal {
                    Button("Remove goal") { confirmRemove(goal) }
                        .buttonStyle(.pill(.quiet))
                        .disabled(isSaving)
                }
            }
            .padding(.horizontal, Metrics.gutter)
            .padding(.vertical, Metrics.Spacing.m)
        }
        .onAppear {
            text = goal?.text ?? ""
            isWriting = true
        }
    }

    private func save() {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        (isSaving, failure) = (true, nil)
        Task {
            let change: DirectoryEntryChange =
                if let goal { .editGoal(goal, text: words) } else { .addGoal(words) }
            failure = await settingsActions.changeDirectoryEntry(change)
            isSaving = false
            if failure == nil { dismiss() }
        }
    }

    private func confirmRemove(_ goal: ProfileSummary.Goal) {
        door?.open(
            .confirm(
                .init(
                    title: "Remove this goal?", message: "Life stops steering toward this goal.",
                    action: GlanceCopy.remove, isDestructive: true
                ) {
                    (isSaving, failure) = (true, nil)
                    Task {
                        failure = await settingsActions.changeDirectoryEntry(.removeGoal(goal))
                        isSaving = false
                        if failure == nil { dismiss() }
                    }
                }), zoom: .system)
    }
}

/// The languages he speaks and reads, shown by their real names, swipe to remove, plus a searchable picker.
private struct LanguagesEditor: View {
    @State private var zoomScope = UUID()
    let initial: [String]
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var codes: [String] = []
    @State private var failure: String?

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text("Languages").font(.settingsTitle).foregroundStyle(Palette.fg)
                        .accessibilityAddTraits(.isHeader)
                    Text("What you speak and read").font(.titleLight).foregroundStyle(Palette.muted)
                }
                .listRowInsets(
                    EdgeInsets(top: 0, leading: Metrics.gutter, bottom: Metrics.Spacing.l, trailing: Metrics.gutter)
                )
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
                if let failure {
                    SettingsFailure(text: failure)
                        .listRowInsets(
                            EdgeInsets(
                                top: 0, leading: Metrics.gutter, bottom: Metrics.Spacing.s, trailing: Metrics.gutter)
                        )
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }
            }
            Section {
                ForEach(codes, id: \.self) { code in
                    let names = LanguageNames.of(code)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                        Text(names.native).font(.rowTitle).foregroundStyle(Palette.fg)
                        if let localized = names.localized {
                            Text(localized).font(.line).foregroundStyle(Palette.muted)
                        }
                    }
                    .padding(.vertical, Metrics.Spacing.s)
                    .frame(maxWidth: .infinity, minHeight: Metrics.Settings.row, alignment: .leading)
                    .listRowInsets(
                        EdgeInsets(top: 0, leading: Metrics.gutter, bottom: 0, trailing: Metrics.gutter)
                    )
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        if codes.count > 1 {
                            Button(GlanceCopy.remove, role: .destructive) { remove(code) }
                        }
                    }
                }
                let addLangSource = zoomID(zoomScope, "addLanguage")
                Button("Add a language") { door?.openSettings(.addLanguage, zoom: .from(addLangSource)) }
                    .buttonStyle(.pill(.quiet))
                    .pageZoomSource(addLangSource)
                    .listRowInsets(
                        EdgeInsets(
                            top: Metrics.Spacing.l, leading: Metrics.gutter, bottom: Metrics.Spacing.l,
                            trailing: Metrics.gutter)
                    )
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Palette.bg)
        .navigationTitle("Languages")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { codes = initial }
        .onChange(of: initial) { _, new in codes = new }
    }

    private func add(_ code: String) {
        guard !codes.contains(code) else { return }
        write(codes + [code])
    }

    private func remove(_ code: String) {
        let next = codes.filter { $0 != code }
        guard !next.isEmpty else { return }
        write(next)
    }

    private func write(_ next: [String]) {
        let previous = codes
        codes = next
        failure = nil
        Task {
            let error = await settingsActions.changeDirectoryEntry(.languages(next))
            if let error {
                codes = previous
                failure = error
            }
        }
    }
}

/// Route wrapper for picking a language to add to his profile.
struct AddLanguageRoute: View {
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.dismiss) private var dismiss
    @State private var failure: String?

    var body: some View {
        let existing = settings.value?.profile?.languages ?? []
        LanguagePickerPage(existing: existing, failure: failure) { addLanguage($0, existing: existing) }
    }

    private func addLanguage(_ code: String, existing: [String]) {
        guard !existing.contains(code) else {
            dismiss()
            return
        }
        failure = nil
        Task {
            let error = await settingsActions.changeDirectoryEntry(.languages(existing + [code]))
            if let error { failure = error } else { dismiss() }
        }
    }
}

/// Searchable list of real language names for "Add a language", also accepting any valid BCP-47 language code.
private struct LanguagePickerPage: View {
    let existing: [String]
    var failure: String?
    let pick: (String) -> Void
    @State private var query = ""

    private var options: [(code: String, native: String, localized: String?)] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return LanguageNames.common
            .filter { !existing.contains($0) }
            .map { code in
                let names = LanguageNames.of(code)
                return (code: code, native: names.native, localized: names.localized)
            }
            .filter { item in
                guard !needle.isEmpty else { return true }
                return item.native.lowercased().contains(needle)
                    || (item.localized?.lowercased().contains(needle) ?? false)
                    || item.code.lowercased().contains(needle)
            }
    }

    /// Any valid BCP-47 code typed in the search field that isn't already added or listed verbatim above.
    private var customCode: (code: String, title: String, detail: String?)? {
        guard let normalized = LanguageNames.normalizedCode(query) else { return nil }
        let lower = normalized.lowercased()
        guard !existing.contains(where: { $0.lowercased() == lower }),
            !options.contains(where: { $0.code.lowercased() == lower })
        else { return nil }
        let names = LanguageNames.of(normalized)
        let detail = names.native.lowercased() == lower ? nil : normalized
        return (code: normalized, title: "Add \(names.native)", detail: detail)
    }

    var body: some View {
        SettingsPageScaffold(title: "Add a language") {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                Field(prompt: "Search or type a code, like sw or pt-BR", text: $query)
                SettingsFailure(text: failure)
                if let custom = customCode {
                    SettingsRowButton(title: custom.title, detail: custom.detail) {
                        pick(custom.code)
                    }
                }
                ForEach(options, id: \.code) { option in
                    SettingsRowButton(title: option.native, detail: option.localized) {
                        pick(option.code)
                    }
                }
            }
        }
    }
}

private enum LanguageNames {
    static let common = [
        "en", "fr", "es", "de", "it", "pt", "nl", "pl", "sv", "no", "da", "fi", "cs", "hu", "ro", "el", "tr", "ru",
        "uk", "ar", "he", "hi", "th", "vi", "id", "ms", "zh", "ja", "ko",
    ]

    /// Accepts standard BCP-47 language tags (`sw`, `pt-BR`, `zh-Hant`) and lowercases the primary subtag.
    static func normalizedCode(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = trimmed.split(separator: "-", omittingEmptySubsequences: false)
        guard let primary = parts.first, (2...3).contains(primary.count),
            primary.allSatisfy({ $0.isASCII && $0.isLetter }),
            parts.dropFirst().allSatisfy({ subtag in
                (2...8).contains(subtag.count) && subtag.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) }
            })
        else { return nil }
        return ([primary.lowercased()] + parts.dropFirst().map(String.init)).joined(separator: "-")
    }

    static func of(_ code: String) -> (native: String, localized: String?) {
        let rawNative = Locale(identifier: code).localizedString(forLanguageCode: code)
        let rawLocalized = Locale.current.localizedString(forLanguageCode: code)
        let native = capitalize(rawNative ?? rawLocalized ?? code)
        let localized = rawLocalized.map(capitalize)
        return (native: native, localized: localized == native ? nil : localized)
    }

    private static func capitalize(_ text: String) -> String {
        guard let first = text.first else { return text }
        return first.uppercased() + text.dropFirst()
    }
}
