import LifeNavigation
import LifeReadState
import LifeSettingsCore
import LifeUI
import LifeWire
import SwiftUI

extension RecordingPrivacy {
    var summary: String {
        (myConversations ? "My conversations" : "Everyone") + (keepsAudio ? ", audio and words" : ", words only")
    }

    var lead: String { myConversations ? "Any conversation you take part in." : "Everything the pendant hears." }

    var note: String {
        lead
            + (keepsAudio
                ? " Audio stays, so you can listen again."
                : " Audio is deleted once the words are clear. You can’t listen again.")
    }
}

extension LifeSettingsActions {
    func savePrivacy(_ choice: RecordingPrivacy, from old: RecordingPrivacy, inSetup: Bool = false) async -> String? {
        let changes = choice.changes.filter { inSetup || !old.changes.contains($0) }
        let result = await changeSettings(changes, under: RecordingPrivacy.voices)
        if result == .saved, choice.keepsLess(than: old) { ClipAudio.clear() }
        return result == .passed ? SettingSaves.unread : result.refusal
    }
}

struct RecordingPrivacyPage: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(LifeSettingsActions.self) private var actions
    @Environment(LifeReachability.self) private var reachability
    @Environment(OutsideThreadDoor.self) private var door
    @State var picked: RecordingPrivacy?
    /// What Life took when the settings couldn't be read again after it, until they are.
    @State private var taken: RecordingPrivacy?
    @State private var failure: String?
    @State private var isSaving = false

    var body: some View {
        let lastRead = settings.value?.recordingPrivacy
        let current = taken ?? lastRead
        let needs = settings.value?.myConversationsNeeds
        PicturePage(title: "Recording privacy") {
            if let choice = picked ?? current { RecordingExample(choice: choice) }
        } choices: {
            if let current {
                let shown = picked ?? current
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    Text("Whose voices are kept?").font(.rowTitle)
                    VoiceChoice(mine: shown.myConversations) { mine in
                        if mine && needs == "local_speech" { return }
                        if mine && needs == "owner_voice" {
                            door.openSettings(.ownerVoiceRecording, zoom: .system)
                            return
                        }
                        var next = shown
                        next.myConversations = mine
                        pick(next, current)
                    }
                    .disabled(needs == "local_speech" && !shown.myConversations)
                    if needs == "local_speech" {
                        SettingsNoteLine(
                            text:
                                "Your computer can’t tell voices apart, so Life can’t know which conversations are yours."
                        )
                    } else if needs == "owner_voice" {
                        SettingsNoteLine(text: "Life needs to know your voice first.")
                    }
                    Text("What is kept?").font(.rowTitle)
                    ChoiceSelector(
                        label: nil, choices: [(true, "Audio and words"), (false, "Words only")],
                        selection: shown.keepsAudio
                    ) { audio in
                        var next = shown
                        next.keepsAudio = audio
                        pick(next, current)
                    }
                    SettingsNoteLine(text: shown.note)
                    if !shown.keepsAudio {
                        SettingsNoteLine(text: "Save a copy still includes the last day’s audio this phone holds.")
                    }
                    if shown.keepsLess(than: current) {
                        SettingsNoteLine(text: "Counts for new recordings. Earlier ones stay.")
                        Button("Use this setting") { save(shown, current) }
                            .buttonStyle(.pill(.filled, isBusy: isSaving))
                    }
                    if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
                }
                .disabled(isSaving || reachability.isOutOfReach)
                .motion(Motion.standard, value: shown)
            } else if settings.value == nil {
                ReadWait(state: settings[""])
            } else {
                SettingsNoteLine(text: "Unknown")
            }
        }
        .onChange(of: lastRead) {
            picked = nil
            taken = nil
        }
        .onChange(of: needs) { picked = nil }
    }

    private func pick(_ next: RecordingPrivacy, _ old: RecordingPrivacy) {
        failure = nil
        picked = next == old ? nil : next
        if next != old && !next.keepsLess(than: old) { save(next, old) }
    }

    private func save(_ choice: RecordingPrivacy, _ old: RecordingPrivacy) {
        guard !isSaving else { return }
        isSaving = true
        Task {
            failure = await actions.savePrivacy(choice, from: old)
            if failure == nil {
                picked = nil
                taken = settings.value?.recordingPrivacy == choice ? nil : choice
            } else if !choice.keepsLess(than: old) {
                picked = nil
            }
            isSaving = false
        }
    }
}

struct VoiceChoice: View {
    let mine: Bool
    let choose: (Bool) -> Void

    var body: some View {
        ChoiceSelector(
            label: "Whose voices are kept?", choices: [(false, "Everyone"), (true, "My conversations")],
            selection: mine, choose: choose)
    }
}

struct RecordingExample: View {
    let choice: RecordingPrivacy

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text("Lunch with Nadia").font(.line).foregroundStyle(Palette.muted)
            line("You", "Shall we eat outside?", Palette.ai)
            line("Nadia", "I’ll bring the bread.", Palette.ok)
            line("Someone", "Table for four?", Palette.muted)
            Text("People talking near you").font(.line).foregroundStyle(Palette.muted).padding(.top, Metrics.Spacing.s)
            if choice.myConversations {
                Text("Deleted").font(.body15).foregroundStyle(Palette.muted)
            } else {
                line("Someone", "Is this seat taken?", Palette.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Metrics.Spacing.l)
        .card(Palette.tint)
        .motion(Motion.morph, value: choice)
    }

    private func line(_ name: String, _ words: String, _ color: Color) -> some View {
        HStack(spacing: Metrics.Spacing.s) {
            Text(name).font(.lineStrong).foregroundStyle(color)
            Text(words).font(.body15).foregroundStyle(Palette.fg)
            Spacer(minLength: 0)
            if choice.keepsAudio {
                Glyph(.wave, size: Metrics.Spacing.l).foregroundStyle(color).accessibilityHidden(true)
            }
        }
    }
}
