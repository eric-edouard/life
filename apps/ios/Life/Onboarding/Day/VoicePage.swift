import LifeOnboarding
import LifeUI
import LifeWire
import SwiftUI

/// His voice: speech into words at the computer where it needs a service, then Hey Life's own page.
/// Recording privacy is its own `SetupPage.recordingPrivacy` step right after voice.
struct VoicePage: View {
    let walk: SetupWalk
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @Environment(LifeSettingsActions.self) private var actions
    @State private var isRefreshing = false

    private enum Step { case words, voice }

    var body: some View {
        let step: Step = needsWords ? .words : .voice
        DaySwap(id: step, value: step) { step in
            switch step {
            case .words:
                ComputerMomentPage(words: .speech, step: "transcription", isLit: false, leave: leave) { _ in
                    LaptopPicture().frame(maxWidth: Metrics.Settings.finishLaptop)
                }
            case .voice:
                HeyLifePage(leave: afterVoice, isUntaught: !isLit).disabled(isRefreshing)
            }
        }
        .task(id: isRefreshing) {
            guard isRefreshing else { return }
            _ = await actions.rereadSettings()
            guard !Task.isCancelled else { return }
            isRefreshing = false
            leave(.next)
        }
    }

    private func afterVoice(_ how: DayLeave) {
        if how == .next { isRefreshing = true } else { leave(how) }
    }

    private var needsWords: Bool { !isLit && walk.isToDo("transcription") }
}
