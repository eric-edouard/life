import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Done and Later under a reminder's ring, then which one he gave. A ring that is over takes no answer.
struct ReminderAnswers: View {
    let reminder: ThreadWireEntry.Reminder
    let thread: LifeThread
    @Environment(LifeStore.self) private var life
    @Environment(CaptureStore.self) private var capture
    @State private var sending: ReminderAnswer.Word?
    @State private var hasFailed = false

    var body: some View {
        switch reminder.state {
        case .waiting:
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                HStack(spacing: Metrics.Spacing.s) {
                    chip("Done", .done)
                    chip(UICopy.later, .later)
                }
                if hasFailed { said("Couldn’t save it. Try again.") }
            }
        case .done: said("Done")
        case .later:
            said(
                reminder.again.map { "\(UICopy.later), at \($0.formatted(date: .omitted, time: .shortened))" }
                    ?? UICopy.later)
        case .over, .unknown: EmptyView()
        }
    }

    private func said(_ words: String) -> some View {
        Text(words).font(.threadCaption).foregroundStyle(Palette.muted)
    }

    private func chip(_ title: String, _ word: ReminderAnswer.Word) -> some View {
        QuietChip(title, isBusy: sending == word) {
            guard sending == nil else { return }
            (sending, hasFailed) = (word, false)
            Task {
                let isSaved = await thread.answerReminder(
                    ReminderAnswer(word, to: reminder), paired: life.pairedLife)
                (sending, hasFailed) = (nil, !isSaved)
                if isSaved { await capture.notifier.answered(reminder: reminder.id) }
            }
        }
        .accessibilityLabel("\(title): \(reminder.title)")
    }
}
