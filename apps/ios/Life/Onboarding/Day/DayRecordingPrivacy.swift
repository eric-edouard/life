import LifeUI
import LifeWire
import SwiftUI

struct DayRecordingPrivacy: View {
    let leave: (DayLeave) -> Void
    @Environment(LifeSettingsActions.self) private var actions
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @State private var choice = RecordingPrivacy(myConversations: true, keepsAudio: true)
    @State private var saving = false
    @State private var failure: String?

    var body: some View {
        DayPage(title: "Whose voices should Life keep?", lead: choice.lead) {
            RecordingExample(choice: choice)
        } middle: {
            VStack(spacing: Metrics.Spacing.l) {
                VoiceChoice(mine: choice.myConversations) { choice.myConversations = $0 }
                Toggle(isOn: $choice.keepsAudio) {
                    Text("Keep the audio").font(.rowTitle)
                    Text(choice.keepsAudio ? "Listen again anytime" : "Deleted once the words are clear").font(.line)
                        .foregroundStyle(Palette.muted)
                }
                if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
            }
        } foot: {
            DayButton(title: "Continue", isBusy: saving, act: save)
            DayQuiet(title: "Not now") { leave(.later) }
        }
        .disabled(saving)
    }

    private func save() {
        saving = true
        Task {
            failure = await actions.savePrivacy(
                choice, from: .init(myConversations: false, keepsAudio: true), inSetup: true)
            saving = false
            if failure == nil {
                onboarding?.change { $0.hasAnsweredRecordingPrivacy = true }
                leave(.next)
            }
        }
    }
}
