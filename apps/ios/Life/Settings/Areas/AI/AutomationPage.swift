import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// What Life may do without asking: the one choice, who does what of three example tasks, then his instructions.
struct AutomationPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(ReadStore<InstructionsView>.self) private var instructionsRead
    @Environment(HostUpdates.self) private var hostUpdates: HostUpdates?
    @Environment(OutsideThreadDoor.self) private var door
    @State private var pending: Automation.Level?
    /// One change at a time, Undo included.
    @State private var isWriting = false
    @State private var change: Change?
    @State private var failure: String?

    /// What his last choice moved here and what puts it back, or what an Undo could not put back (no `undo`).
    private struct Change {
        let words: String
        let undo: SettingValue?
    }

    var body: some View {
        let view = settingsRead.value
        let automation = view?.automation
        let level = pending ?? automation?.level
        PicturePage(
            title: SettingsArea.automation.title, subtitle: "What can Life do without asking?", isWide: true,
            place: .automation
        ) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                if let automation {
                    ChoiceSelector(
                        label: "What Life can do without asking",
                        choices: automation.levels.map { ($0.id, $0.label) }
                            + (level == .custom ? [(.custom, "Custom")] : []),
                        selection: level, choose: { choose($0, in: automation) }
                    )
                    .disabled(life.isOutOfReach)
                } else {
                    ReadWait(state: settingsRead[""])
                }
                // A computer with no levels still has the parts, each with its switch.
                if level == .custom || automation == nil, let parts = view?.automationParts {
                    SettingsRowButton(title: parts.sentence, id: AID.settingsParts, open: openParts)
                }
                if let change {
                    HStack(spacing: Metrics.Spacing.m) {
                        Text(change.words).font(.line).foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if let undo = change.undo {
                            GlassKey(title: "Undo", isDisabled: isWriting) {
                                write(.undoAutomation(undo), showing: nil)
                            }
                            .accessibilityIdentifier(AID.settingsUndo)
                        }
                    }
                    .appears()
                }
                if automation?.needsTodoApp == true {
                    let list = view?.setting(TodoApp.key)
                    let missing = TodoApp.missing(list?.value, isWindows: hostUpdates?.status?.platform == .windows)
                    SettingsRowButton(
                        title: missing.title, detail: missing.detail,
                        zooming: {
                            if let list { door.openSetting(list, zoom: .from($0)) }
                        })
                }
                SettingsFailure(text: failure)
            }
        } picture: {
            if let parts = pending.flatMap({ view?.automationParts(at: $0) }) ?? view?.automationParts {
                AutomationExample(parts: parts)
            }
        } choices: {
            SettingsNoteLine(text: "Life always asks before sending or paying.")
                .padding(.bottom, Metrics.Spacing.l)
            OwnWordsList(
                title: "Instructions", addTitle: "Add instruction", addID: AID.instructionsAdd,
                empty: "Nothing yet. Tell Life how you like things done.",
                lines: (instructionsRead.value?.genericLines ?? []).filter { !$0.isException }
                    .sorted { $0.at > $1.at }
            ) {
                door.open(.settings(.ownWords(OwnWords())), zoom: .system)
            }
            namedPlaceRow { NamedPlaceRow(area: .automation) }
                .padding(.top, Metrics.Spacing.l)
        }
        .task {
            async let settings: Void = life.refreshSettings()
            async let instructions: Void = life.refreshInstructions()
            _ = await (settings, instructions)
        }
    }

    private func openParts() {
        door.open(
            .settings(
                .detail(
                    SettingDetail(title: "Automation", lead: "Each part on its own.", keys: AutomationParts.keys))),
            zoom: .system)
    }

    private func choose(_ level: Automation.Level, in automation: Automation) {
        guard !isWriting, level != automation.level, let choice = automation.levels.first(where: { $0.id == level })
        else {
            return
        }
        guard choice.needsConfirm else {
            write(.automation(level, confirmed: false), showing: level)
            return
        }
        door.open(
            .confirm(
                .init(
                    title: "\(choice.label)?",
                    message: settingsRead.value.flatMap { now in
                        now.automationParts.flatMap { parts in
                            now.automationParts(at: level).flatMap { parts.changed(to: $0, named: now.label) }
                        }
                    } ?? "",
                    action: "Change"
                ) {
                    write(.automation(level, confirmed: true), showing: level)
                }), zoom: .system)
    }

    /// Writes, then says what moved from what Life holds before and after.
    private func write(_ request: SettingChangeRequest, showing level: Automation.Level?) {
        guard !isWriting else { return }
        let before = settingsRead.value?.automationParts
        (isWriting, pending, failure) = (true, level, nil)
        Task {
            let result = await life.changeAutomation(request)
            (isWriting, pending) = (false, nil)
            failure = result.failure
            guard let done = result.change else {
                // A refused Undo would be refused again: Life's reason stays, the button goes.
                if level == nil { Motion.animate { change = nil } }
                return
            }
            let now = settingsRead.value
            let words = before.flatMap { was in
                now.flatMap { now in now.automationParts.flatMap { was.changed(to: $0, named: now.label) } }
            }
            Motion.animate {
                change =
                    level == nil
                    ? done.note.map { Change(words: $0, undo: nil) }
                    : done.undo.map { Change(words: words ?? "Changed.", undo: $0) }
            }
        }
    }
}

extension SettingsView {
    fileprivate func label(_ key: String) -> String { setting(key)?.label ?? key }
}

/// Who does what of three made-up tasks, drawn from the four parts as they really are.
struct AutomationExample: View {
    let parts: AutomationParts
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        ExampleFigure(
            caption: "Example",
            spoken: parts.examples.map { example in
                "\(example.task): \([example.life, example.you].compactMap(\.self).joined(separator: ", "))"
            }.joined(separator: ". ")
        ) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l + Metrics.Spacing.xs) {
                ForEach(parts.examples) { example in
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        Text(example.task).font(.rowTitle).foregroundStyle(Palette.fg)
                        ShareBar(share: example.share)
                        let words =
                            size.isAccessibilitySize
                            ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
                        words {
                            if let life = example.life { Text(life) }
                            if !size.isAccessibilitySize { Spacer(minLength: Metrics.Spacing.s) }
                            if let you = example.you { Text(you) }
                        }
                        .font(.line).foregroundStyle(Palette.muted)
                    }
                }
            }
        }
    }
}
