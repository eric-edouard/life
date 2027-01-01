import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// One Preferences view in Settings (approved variant A): lists editable response preferences from `read_instructions`
/// and offers scoped reset-all for ONLY `personality` and `format`, never `approvals` (a permission), with confirmation, partial-failure handling and Undo.
struct PreferencesPage: View {
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<InstructionsView>.self) private var instructions
    @Environment(OutsideThreadDoor.self) private var door
    @AppStorage(DeveloperPage.shownKey) private var isDeveloper = false
    @State private var isResetting = false
    @State private var failure: String?
    @State private var undoReset: [PreferenceSnapshot] = []

    var body: some View {
        SettingsPageScaffold(
            title: "Preferences",
            question: "Tell Life what you prefer, or edit the words it uses here.",
            ask: .preferences
        ) {
            if let view = instructions.value {
                EmptyView().onAppear { onboarding?.reporter.clearUiFailure("settings") }
                if reachability.isOutOfReach {
                    SettingsNoteLine(text: "Last known, from before the connection was lost.")
                        .padding(.bottom, Metrics.Spacing.m)
                }
                SettingsGroupTitle(title: "How Life behaves", isFirst: true)
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    ForEach(view.preferences) { pref in
                        SettingsRowButton(
                            title: pref.title,
                            detail: pref.isCustomized ? "Customized" : "Life default",
                            id: AID.preferenceRow(pref.key),
                            zooming: { door.openSettings(.preference(pref.key), zoom: .from($0)) }
                        )
                    }
                }

                if !view.skills.isEmpty {
                    SettingsGroupTitle(title: "Learned skills")
                    VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                        ForEach(view.skills.filter { $0.status != .removed }) { skill in
                            skillRow(skill)
                        }
                    }
                    let removed: [InstructionsView.LearnedSkill] = view.skills.filter { $0.status == .removed }
                    if !removed.isEmpty {
                        DisclosureGroup("Removed skills") {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                                ForEach(removed) { skill in skillRow(skill) }
                            }
                        }
                    }
                }

                let resettable = view.resettableCustomizedPreferences
                if !resettable.isEmpty {
                    Button {
                        confirmResetAll(resettable)
                    } label: {
                        HStack(spacing: Metrics.Spacing.s) {
                            Glyph(.undo, size: 16)
                            Text("Reset all preferences")
                        }
                    }
                    .buttonStyle(.pill(.quiet, isBusy: isResetting))
                    .disabled(reachability.isOutOfReach || isResetting)
                    .padding(.top, Metrics.Spacing.l)
                    .accessibilityIdentifier(AID.preferenceResetAll)
                }

                if !undoReset.isEmpty {
                    GlassKey(
                        title: "Undo last reset", mark: .undo, isDisabled: reachability.isOutOfReach || isResetting
                    ) {
                        runUndoReset()
                    }
                    .padding(.top, Metrics.Spacing.m)
                    .accessibilityIdentifier(AID.preferenceUndo)
                }

                SettingsFailure(text: failure)
                    .padding(.top, Metrics.Spacing.s)
            } else {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    ReadWait(state: instructions[""])
                    if case .failed = instructions[""].shown() {
                        GlassKey(title: "Try again") {
                            onboarding?.reporter.uiFailure("settings", action: "retry")
                            retryRefresh()
                        }
                        .onAppear { onboarding?.reporter.uiFailure("settings", action: "shown") }
                    } else if case .unreachable = instructions[""].shown() {
                        GlassKey(title: "Try again") {
                            onboarding?.reporter.uiFailure("settings", action: "retry")
                            retryRefresh()
                        }
                        .onAppear { onboarding?.reporter.uiFailure("settings", action: "shown") }
                    }
                }
            }
            developer
        }
        .task { await settingsActions.refreshInstructions() }
    }

    /// Developer mode: its own page's row, and the pendant light's "Off" level.
    private var developer: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            SettingsGroupTitle(title: "For building Life")
            Row(title: "Developer mode", isInList: true) {
                RowSwitch(title: "Developer mode", isOn: isDeveloper) { isDeveloper = $0 }
            }
            .padding(.horizontal, -Metrics.Spacing.l)
            .frame(minHeight: Metrics.Settings.row)
            if isDeveloper {
                SettingsRowButton(
                    title: "Developer", detail: "Building and testing",
                    zooming: { door.openSettings(.developer, zoom: .from($0)) })
            }
        }
    }

    private func retryRefresh() {
        Task { await settingsActions.refreshInstructions() }
    }

    private func skillRow(_ skill: InstructionsView.LearnedSkill) -> some View {
        let detail: String =
            switch skill.status {
            case .active: "On"
            case .disabled: "Off"
            case .removed: "Removed"
            case .unknown: "Unknown"
            }
        return SettingsRowButton(
            title: skill.description,
            detail: detail,
            id: "settings.skill." + skill.id
        ) { source in
            door.openSettings(.learnedSkill(skill.id), zoom: .from(source))
        }
    }

    private func confirmResetAll(_ targets: [InstructionsView.Preference]) {
        let names = targets.map(\.title).formatted(.list(type: .and))
        door.open(
            .confirm(
                .init(
                    title: "Reset preferences?",
                    message:
                        "Restore the defaults for \(names). Your other instructions, permissions and history stay as they are.",
                    action: "Reset all preferences",
                    isDestructive: true
                ) {
                    runResetAll(targets)
                }), zoom: .system)
    }

    private func runResetAll(_ targets: [InstructionsView.Preference]) {
        guard !isResetting else { return }
        (isResetting, failure) = (true, nil)
        Task {
            let outcome = await PreferenceReset.run(targets: targets) { request in
                await settingsActions.applyOwnerInstruction(request)
            }
            isResetting = false
            failure = outcome.failureMessage
            undoReset = outcome.succeeded
        }
    }

    private func runUndoReset() {
        guard !isResetting, !undoReset.isEmpty else { return }
        let snapshots = undoReset
        (isResetting, failure) = (true, nil)
        Task {
            var restored: [String] = []
            var failed: [(title: String, reason: String)] = []
            for snapshot in snapshots {
                let request = InstructionRequest(
                    scope: snapshot.scope, about: nil, text: snapshot.text, said: snapshot.text,
                    effect: nil, until: nil, replaces: nil)
                if let reason = await settingsActions.applyOwnerInstruction(request) {
                    failed.append((snapshot.title, reason))
                } else {
                    restored.append(snapshot.title)
                }
            }
            isResetting = false
            if failed.isEmpty {
                undoReset = []
            } else {
                undoReset = snapshots.filter { snap in failed.contains { $0.title == snap.title } }
                let failedText = failed.map { "\($0.title): \($0.reason)" }.joined(separator: " ")
                if restored.isEmpty {
                    failure = "Couldn’t undo reset. \(failedText)"
                } else {
                    let okNames = restored.formatted(.list(type: .and))
                    failure = "Restored \(okNames). Couldn’t restore \(failedText)"
                }
            }
        }
    }
}

/// One preference's detail screen (approved variant A): Current, Default and History tabs, direct prose editing with
/// stale-edit protection, scoped reset with confirmation, and Undo.
struct PreferenceDetailPage: View {
    private enum Tab: Hashable { case current, `default`, history }

    let key: String
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<InstructionsView>.self) private var instructions
    @Environment(OutsideThreadDoor.self) private var door

    @State private var tab: Tab = .current
    @State private var isEditing = false
    @State private var draft = ""
    @State private var editingBaseLine: String?
    @State private var editingBaseText = ""
    @State private var showRemoved = false
    @State private var isSaving = false
    @State private var failure: String?
    @State private var undoSnapshot: (prior: PreferenceSnapshot, applied: InstructionsView.Preference)?
    @FocusState private var isWriting: Bool

    var body: some View {
        let view = instructions.value
        let pref = view?.preference(key)
        SettingsPageScaffold(
            title: pref?.title ?? "Preference",
            question: pref.map { $0.isCustomized ? "Customized by you" : "Using Life’s default" },
            ask: isEditing ? nil : .preferences
        ) {
            if let view, let pref {
                if reachability.isOutOfReach {
                    SettingsNoteLine(text: "Last known, from before the connection was lost.")
                        .padding(.bottom, Metrics.Spacing.m)
                }
                if isEditing {
                    editor(pref)
                } else {
                    viewer(pref, in: view)
                }
            } else if view != nil {
                Text("This preference isn’t available on this computer.")
                    .font(.titleLight).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                ReadWait(state: instructions[""])
            }
        }
        .toolbar {
            if let pref, !isEditing {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        beginEditing(pref)
                    } label: {
                        HStack(spacing: Metrics.Spacing.xs) {
                            Glyph(.pencil, size: 15)
                            Text("Edit").font(.lineStrong)
                        }
                    }
                    .disabled(reachability.isOutOfReach || isSaving)
                    .accessibilityIdentifier(AID.preferenceEdit)
                }
            }
        }
        .task { await settingsActions.refreshInstructions() }
    }

    @ViewBuilder
    private func viewer(_ pref: InstructionsView.Preference, in view: InstructionsView) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            ChoiceSelector(
                label: "Preference view",
                choices: [(.current, "Current"), (.default, "Default"), (.history, "History")],
                selection: tab
            ) { picked in
                tab = picked
                failure = nil
            }

            switch tab {
            case .current:
                currentTab(pref)
            case .default:
                defaultTab(pref)
            case .history:
                historyTab(pref, entries: view.preferenceHistory(for: pref))
            }

            if let undo = undoSnapshot, undo.applied == pref, tab != .history {
                GlassKey(title: "Undo last change", mark: .undo, isDisabled: reachability.isOutOfReach || isSaving) {
                    performUndo(pref, to: undo.prior)
                }
                .accessibilityIdentifier(AID.preferenceUndo)
            }

            SettingsFailure(text: failure)
        }
    }

    @ViewBuilder
    private func currentTab(_ pref: InstructionsView.Preference) -> some View {
        let diff = PreferenceDiff(current: pref.current, defaultText: pref.defaultText)
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            proseBlock {
                if pref.isCustomized, diff.hasPartialHighlights {
                    Text(highlightedText(diff))
                        .font(.body15)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    Text(pref.current)
                        .font(.body15)
                        .foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if pref.isCustomized, diff.hasPartialHighlights {
                Text("Your changes are highlighted.")
                    .font(.line).foregroundStyle(Palette.ai)
            }

            if pref.isCustomized, !diff.removedFromDefault.isEmpty {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Button {
                        Motion.animate { showRemoved.toggle() }
                    } label: {
                        HStack(spacing: Metrics.Spacing.xs) {
                            Text(
                                showRemoved
                                    ? "Hide removed default wording"
                                    : "Removed from default (\(diff.removedFromDefault.count))"
                            )
                            .font(.lineStrong).foregroundStyle(Palette.muted)
                        }
                        .frame(minHeight: Metrics.tapTarget, alignment: .leading)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)

                    if showRemoved {
                        proseBlock {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                                ForEach(diff.removedFromDefault, id: \.self) { sentence in
                                    Text(sentence)
                                        .font(.line).foregroundStyle(Palette.muted)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        }
                    }
                }
            }

            if pref.isCustomized {
                resetButton(pref)
            }
        }
    }

    @ViewBuilder
    private func defaultTab(_ pref: InstructionsView.Preference) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            proseBlock {
                Text(pref.defaultText)
                    .font(.body15).foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text("Life’s built-in wording for \(pref.title.lowercased()).")
                .font(.line).foregroundStyle(Palette.muted)
            if pref.isCustomized {
                resetButton(pref)
            }
        }
    }

    @ViewBuilder
    private func historyTab(_ pref: InstructionsView.Preference, entries: [Instruction]) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if entries.isEmpty {
                Text("No earlier versions yet.")
                    .font(.line).foregroundStyle(Palette.muted)
            } else {
                ForEach(entries) { entry in
                    proseBlock {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                            Text(entry.id == pref.line ? "Current · " + historyMeta(entry) : historyMeta(entry))
                                .font(.line).foregroundStyle(Palette.muted)
                            Text(entry.text)
                                .font(.body15).foregroundStyle(Palette.fg)
                                .fixedSize(horizontal: false, vertical: true)
                            if !entry.said.isEmpty, entry.said != entry.text {
                                SaidMessage(text: entry.said, line: PhoneCopy.youSaid)
                            }
                            if let understood = entry.understood, understood != entry.text {
                                Text(understood).font(.line).foregroundStyle(Palette.muted)
                            }
                            if entry.id != pref.line, entry.text != pref.current {
                                QuietChip(
                                    title: "Restore", look: .pill, isDisabled: reachability.isOutOfReach || isSaving
                                ) {
                                    restoreHistory(entry, onto: pref)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func editor(_ pref: InstructionsView.Preference) -> some View {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let previewDiff = PreferenceDiff(current: trimmed, defaultText: pref.current)
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text("These are the exact words Life will use.")
                .font(.line).foregroundStyle(Palette.muted)

            DictationField(
                prompt: "Write what Life should do",
                label: pref.title,
                text: $draft,
                axis: .vertical,
                focused: $isWriting,
                recoveryTarget: "pref:\(pref.key)"
            )
            .font(.body15).foregroundStyle(Palette.fg)
            .padding(.horizontal, Metrics.Spacing.content).padding(.vertical, Metrics.Spacing.s)
            .frame(minHeight: Metrics.Settings.words, alignment: .top)
            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
            .disabled(isSaving)

            if !trimmed.isEmpty, trimmed != pref.current {
                if trimmed == pref.defaultText {
                    Text("Matches Life’s default. Saving will reset this preference.")
                        .font(.line).foregroundStyle(Palette.ai)
                } else if previewDiff.hasPartialHighlights || !previewDiff.removedFromDefault.isEmpty {
                    Text(
                        previewDiff.removedFromDefault.isEmpty
                            ? "Preview: adds new wording while keeping the rest."
                            : "Preview: updates wording and removes \(previewDiff.removedFromDefault.count) earlier \(previewDiff.removedFromDefault.count == 1 ? "line" : "lines")."
                    )
                    .font(.line).foregroundStyle(Palette.ai)
                }
            }

            SettingsFailure(text: failure)

            Button("Save changes") { saveDraft(pref) }
                .buttonStyle(.pill(.filled, isBusy: isSaving))
                .disabled(reachability.isOutOfReach || isSaving || trimmed.isEmpty)
                .accessibilityIdentifier(AID.preferenceSave)

            Button("Cancel") {
                isEditing = false
                failure = nil
            }
            .buttonStyle(.pill(.quiet))
            .disabled(isSaving)
        }
        .onAppear { isWriting = true }
    }

    private func resetButton(_ pref: InstructionsView.Preference) -> some View {
        Button {
            confirmReset(pref)
        } label: {
            HStack(spacing: Metrics.Spacing.s) {
                Glyph(.undo, size: 16)
                Text("Reset to default")
            }
        }
        .buttonStyle(.pill(.quiet, isBusy: isSaving))
        .disabled(reachability.isOutOfReach || isSaving)
        .accessibilityIdentifier(AID.preferenceReset)
    }

    private func proseBlock<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        content()
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Metrics.Spacing.l)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
    }

    private func highlightedText(_ diff: PreferenceDiff) -> AttributedString {
        var result = AttributedString()
        for segment in diff.segments {
            var part = AttributedString(segment.text)
            part.foregroundColor = segment.isChanged ? Palette.ai : Palette.fg
            result.append(part)
        }
        return result
    }

    private func historyMeta(_ entry: Instruction) -> String {
        let date = entry.at.formatted(date: .abbreviated, time: .shortened)
        let source = entry.via == "tap" ? "Edited in Settings" : "In conversation"
        let wasReset = entry.until.map { $0 <= entry.at } ?? false
        return wasReset ? "\(date) · \(source) · Reset" : "\(date) · \(source)"
    }

    private func beginEditing(_ pref: InstructionsView.Preference) {
        draft = pref.current
        editingBaseLine = pref.line
        editingBaseText = pref.current
        failure = nil
        isEditing = true
    }

    private func saveDraft(_ pref: InstructionsView.Preference) {
        guard !isSaving else { return }
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            failure = "Write what you want first."
            return
        }
        guard pref.line == editingBaseLine, pref.current == editingBaseText else {
            failure = "This preference changed while you were editing. Review the current wording before saving."
            return
        }
        guard let request = pref.saveRequest(text: trimmed) else {
            isEditing = false
            return
        }
        let prior = PreferenceSnapshot(of: pref)
        (isSaving, failure) = (true, nil)
        Task {
            let reason = await settingsActions.applyOwnerInstruction(request)
            isSaving = false
            if let reason {
                failure = reason
            } else {
                undoSnapshot = instructions.value?.preference(key).flatMap { applied in
                    applied.current == (request.until == "now" ? pref.defaultText : request.text)
                        ? (prior, applied) : nil
                }
                isEditing = false
                tab = .current
            }
        }
    }

    private func confirmReset(_ pref: InstructionsView.Preference) {
        door.open(
            .confirm(
                .init(
                    title: "Restore default wording?",
                    message: "\(pref.defaultText)\n\nYour current wording stays in history.",
                    action: "Restore default",
                    isDestructive: true
                ) {
                    performReset(pref)
                }), zoom: .system)
    }

    private func performReset(_ pref: InstructionsView.Preference) {
        guard !isSaving, let request = pref.resetRequest() else { return }
        let prior = PreferenceSnapshot(of: pref)
        (isSaving, failure) = (true, nil)
        Task {
            let reason = await settingsActions.applyOwnerInstruction(request)
            isSaving = false
            if let reason {
                failure = reason
            } else {
                undoSnapshot = instructions.value?.preference(key).flatMap { applied in
                    applied.current == (request.until == "now" ? pref.defaultText : request.text)
                        ? (prior, applied) : nil
                }
                tab = .current
            }
        }
    }

    private func restoreHistory(_ entry: Instruction, onto pref: InstructionsView.Preference) {
        guard !isSaving, let request = pref.restoreRequest(text: entry.text) else { return }
        let prior = PreferenceSnapshot(of: pref)
        (isSaving, failure) = (true, nil)
        Task {
            let reason = await settingsActions.applyOwnerInstruction(request)
            isSaving = false
            if let reason {
                failure = reason
            } else {
                undoSnapshot = instructions.value?.preference(key).flatMap { applied in
                    applied.current == (request.until == "now" ? pref.defaultText : request.text)
                        ? (prior, applied) : nil
                }
                tab = .current
            }
        }
    }

    private func performUndo(_ pref: InstructionsView.Preference, to prior: PreferenceSnapshot) {
        guard !isSaving, let request = pref.undoRequest(to: prior) else { return }
        (isSaving, failure) = (true, nil)
        Task {
            let reason = await settingsActions.applyOwnerInstruction(request)
            isSaving = false
            if let reason {
                failure = reason
            } else {
                undoSnapshot = nil
                tab = .current
            }
        }
    }
}
