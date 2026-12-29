import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

internal struct LearnedSkillPage: View {
    internal typealias Skill = InstructionsView.LearnedSkill

    private static let maxSkillTextLength: Int = 2000

    internal let id: String

    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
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
                Text("This skill is no longer available.")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                ReadWait(state: instructions[""])
            }
        }
        .task { await settingsActions.refreshInstructions() }
    }

    @ViewBuilder
    private func content(_ skill: Skill) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if reachability.isOutOfReach {
                SettingsNoteLine(text: "Last known, from before the connection was lost.")
            }
            if let base = editing {
                editor(base)
            } else {
                details(skill)
            }
            SettingsFailure(text: failure)
        }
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
                focused: $focused,
                recoveryTarget: "skill:\(id)"
            )
            .composerGlassRow()
            .padding(.vertical, Metrics.Spacing.s)
        }
        .disabled(busy)
        Button("Save changes") { change(base, .edited, text: words) }
            .buttonStyle(.pill(.filled, isBusy: busy))
            .disabled(
                reachability.isOutOfReach || busy || words.isEmpty || words == base.text
                    || words.utf16.count > Self.maxSkillTextLength
            )
        Button("Cancel") {
            editing = nil
            failure = nil
        }
        .buttonStyle(.pill(.quiet))
        .disabled(busy)
    }

    @ViewBuilder
    private func details(_ skill: Skill) -> some View {
        Text(skill.text)
            .font(.body15)
            .foregroundStyle(Palette.fg)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
        SettingsGroupTitle(title: "Why Life learned this")
        Text(skill.reason)
            .font(.line)
            .foregroundStyle(Palette.muted)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
        actions(skill)
    }

    @ViewBuilder
    private func actions(_ skill: Skill) -> some View {
        let isMutationDisabled: Bool = reachability.isOutOfReach || busy
        switch skill.status {
        case .active, .disabled:
            SettingsSwitchLine(
                title: "Use this skill",
                isOn: skill.status == .active
            ) { isOn in
                change(skill, isOn ? .enabled : .disabled)
            }
            .disabled(isMutationDisabled)
            GlassKey(title: "Edit", mark: .pencil, isDisabled: isMutationDisabled) {
                draft = skill.text
                editing = skill
                failure = nil
                focused = true
            }
            if let undo, undo.revision == skill.at {
                GlassKey(title: "Undo edit", mark: .undo, isDisabled: isMutationDisabled) {
                    change(skill, .edited, text: undo.text)
                }
            }
            Button(role: .destructive) {
                change(skill, .removed)
            } label: {
                Text("Remove skill")
                    .foregroundStyle(Palette.flag)
            }
            .buttonStyle(.pill(.quiet))
            .disabled(isMutationDisabled)
        case .removed:
            GlassKey(title: "Restore and turn on", mark: .undo, isDisabled: isMutationDisabled) {
                change(skill, .enabled)
            }
        case .unknown:
            Text("This skill’s status isn’t recognized by this version of Life.")
                .font(.line)
                .foregroundStyle(Palette.muted)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func change(_ skill: Skill, _ kind: InstructionsView.SkillChangeKind, text: String? = nil) {
        guard !busy, let request: InstructionRequest = skill.request(kind, text: text) else { return }
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            failure = await settingsActions.applyOwnerInstruction(request)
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
