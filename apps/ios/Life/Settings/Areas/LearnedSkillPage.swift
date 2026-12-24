import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

internal struct LearnedSkillPage: View {
    internal typealias Skill = InstructionsView.LearnedSkill

    private static let maxSkillTextLength: Int = 2000

    internal let id: String

    @Environment(LifeStore.self) private var life: LifeStore
    @Environment(ReadStore<InstructionsView>.self) private var instructions: ReadStore<InstructionsView>
    @State private var draft: String = ""
    @State private var editing: Skill?
    @State private var undo: (revision: String, text: String)?
    @State private var busy: Bool = false
    @State private var failure: String?
    @FocusState private var focused: Bool

    internal var body: some View {
        let view: InstructionsView? = instructions.value
        let skill: Skill? = view?.skills.first { $0.id == id }
        SettingsPageScaffold(
            title: "Learned skill",
            question: skill?.description,
            ask: editing == nil ? .preferences : nil
        ) {
            if let skill {
                content(skill)
            } else if view != nil {
                SettingsNoteLine(text: "This skill is no longer available.")
            } else {
                ReadWait(state: instructions[""])
            }
        }
        .task { await life.refreshInstructions() }
    }

    @ViewBuilder
    private func content(_ skill: Skill) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if life.isOutOfReach {
                SettingsNoteLine(text: "Last known, from before the connection was lost.")
            }
            if let base = editing {
                editor(base)
            } else {
                details(skill)
            }
            SettingsFailure(text: failure)
        }
        .disabled(life.isOutOfReach || busy)
    }

    @ViewBuilder
    private func editor(_ base: Skill) -> some View {
        let words: String = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        ComposerGlass {
            DictationField(
                prompt: "How should Life handle this?",
                label: "Skill",
                text: $draft,
                axis: .vertical,
                focused: $focused
            )
            .composerGlassRow()
            .padding(.vertical, Metrics.Spacing.s)
        }
        Button("Save changes") { change(base, .edited, text: words) }
            .buttonStyle(.pill(.filled, isBusy: busy))
            .disabled(words.isEmpty || words == base.text || words.utf16.count > Self.maxSkillTextLength)
        Button("Cancel") {
            editing = nil
            failure = nil
        }
        .buttonStyle(.pill(.quiet))
    }

    @ViewBuilder
    private func details(_ skill: Skill) -> some View {
        Text(skill.text)
            .font(.body15)
            .foregroundStyle(Palette.fg)
            .fixedSize(horizontal: false, vertical: true)
        SettingsGroupTitle(title: "Why Life learned this")
        SettingsNoteLine(text: skill.reason)
        if skill.status == .removed {
            GlassKey(title: "Restore and turn on", mark: .undo) { change(skill, .enabled) }
        } else {
            Toggle(
                "Use this skill",
                isOn: Binding(
                    get: { skill.status == .active },
                    set: { change(skill, $0 ? .enabled : .disabled) }
                )
            )
            GlassKey(title: "Edit", mark: .pencil) {
                draft = skill.text
                editing = skill
                failure = nil
                focused = true
            }
            if let undo, undo.revision == skill.at {
                GlassKey(title: "Undo edit", mark: .undo) {
                    change(skill, .edited, text: undo.text)
                }
            }
            Button("Remove skill", role: .destructive) { change(skill, .removed) }
        }
    }

    private func change(_ skill: Skill, _ kind: InstructionsView.SkillChangeKind, text: String? = nil) {
        guard !busy else { return }
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            failure = await life.applyOwnerInstruction(skill.request(kind, text: text))
            guard failure == nil else { return }
            editing = nil
            undo = nil
            let latest: Skill? = instructions.value?.skills.first { $0.id == id }
            if kind == .edited, let latest, latest.text == text, latest.at != skill.at {
                undo = (latest.at, skill.text)
            }
        }
    }
}
