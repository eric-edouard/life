import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Quick changes over the field while he says what to change in `reminder`, each sent as his words.
struct ReminderChanges: View {
    let reminder: ThreadWireEntry.Reminder
    let pick: (String) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: Metrics.Spacing.s) {
                ForEach(reminder.quickChanges(), id: \.self) { change in
                    Button(change) { pick(change) }
                        .buttonStyle(.pill(.quiet, size: .compact, isCompactWidth: true))
                        // The thread runs under the chips.
                        .background(Palette.bg, in: .capsule)
                }
            }
        }
        .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal).scrollClipDisabled()
    }
}

extension LifeThread.ChangedReminder.Question {
    /// What the field says while it is empty.
    var prompt: String {
        switch self {
        case .change: "What should change?"
        case .when: "When?"
        }
    }
}

extension LifeThread.ChangedReminder {
    /// The same for VoiceOver, which hears no row beside the field.
    var spokenPrompt: String {
        switch asks {
        case .change: "What should change in “\(reminder.title)”?"
        case .when: "When should “\(reminder.title)” come back?"
        }
    }
}
