#if DEBUG
    import Foundation
    import LifeReadState
    import LifeUI
    import LifeWire
    import SwiftUI

    extension View {
        /// A Pendant or Phone page over made-up settings: `values` are JSON by key, `unknown` the keys Life couldn't read.
        func areaPreview(
            _ values: [String: String] = [:], unknown: Set<String> = [], cloudStep: String = "done",
            isRead: Bool = true,
            nightlyReport: String = "null", needs: String = "nothing"
        ) -> some View {
            let life = LifeStore(path: NetworkPath())
            if isRead,
                let view = AreaSample.view(
                    values, unknown: unknown, cloudStep: cloudStep, nightlyReport: nightlyReport, needs: needs)
            {
                life.settings.apply(.succeeded(view, .now))
            }
            let capture = CaptureStore.preview(.healthyRecording)
            return inPreviewStack()
                .stores(in: life)
                .environment(life)
                .environment(OutsideThreadDoor())
                .environment(capture)
                .previewSync(capture: capture)
                .environment(PlaybackStore(library: nil, sync: nil))
                .environment(OnboardingStore(capture: capture, life: life))
        }
    }

    /// Only what these pages draw, in Life's wire shape.
    private enum AreaSample {
        private static let onOff = #""control":{"kind":"switch"}"#
        private static let words =
            #"{"kind":"object","fields":[\#(field("title", "Title")),\#(field("body", "Text"))]}"#

        private static func field(_ key: String, _ label: String, editor: String = #"{"kind":"text"}"#) -> String {
            #"{"key":"\#(key)","label":"\#(label)","required":false,"editor":\#(editor)}"#
        }

        private static func pills(_ choices: [(String, String)]) -> String {
            let list = choices.map { #"{"label":"\#($0.0)","value":\#($0.1)}"# }.joined(separator: ",")
            return #""control":{"kind":"pills"},"choices":[\#(list)]"#
        }

        /// Key, label, section, control and choices, value.
        private static let settings: [(key: String, label: String, section: String, shape: String, value: String)] = [
            (
                "phone.pendantLight", "Pendant light", "pendant",
                pills([("Dim", "10"), ("Low", "35"), ("Medium", "65"), ("Bright", "100")]), "65"
            ),
            ("phone.pendantLightOff", "Light off", "developer", onOff, "false"),
            (
                "voice.keptVoices", "Whose voices are kept?", "pendant",
                pills([("Everyone", #""everyone""#), ("My conversations", #""my_conversations""#)]), #""everyone""#
            ),
            (
                "voice.keptAudio", "What is kept?", "pendant",
                pills([("Audio and words", #""audio_and_words""#), ("Words only", #""words""#)]), #""audio_and_words""#
            ),
            ("voice.heyLife", "Hey Life", "pendant", onOff, "true"),
            (
                "voice.transcriber", "Transcriber", "developer",
                pills([
                    ("On your computer", #""local""#), ("Cloud for some languages", #""hybrid""#),
                    ("Cloud", #""mai""#),
                ]), #""local""#
            ),
            (
                "voice.heyLifeTranscriber", "Transcribe “Hey Life” with", "pendant",
                pills([("On your computer", #""host""#), ("Cloud", #""mai""#)]), #""host""#
            ),
            ("transcription", "Transcribe audio", "pendant", onOff, "true"),
            ("voice.speakers", "Speaker recognition", "pendant", onOff, "true"),
            ("voiceNaming", "Voice naming", "pendant", onOff, "false"),
            ("voiceGuessesShown", "Show guesses", "pendant", onOff, "false"),
            ("vocabulary", "Vocabulary", "pendant", #""control":{"kind":"list"}"#, "[]"),
            (
                "phone.pendantBatteryWarning", "Low battery alert", "notifications",
                pills([("Off", "0"), ("20%", "20")]), "20"
            ),
            (
                "phone.pendantStorageWarning", "Full storage alert", "notifications",
                pills([("Off", "0"), ("90%", "90")]), "90"
            ),
            (
                "openAppAfterMinutes", "Open Life reminder", "notifications",
                pills([("Off", "0"), ("15 min", "15")]), "15"
            ),
            ("phone.noPendant", "Use without a pendant", "pendant", onOff, "false"),
            (
                "phone.appearance", "Theme", "appearance",
                pills([("Auto", #""auto""#), ("Light", #""light""#), ("Dark", #""dark""#)]), #""auto""#
            ),
            ("phone.haptics", "Haptics", "appearance", onOff, "true"),
            ("phone.siri", "Siri", "general", onOff, "true"),
            ("agentService.promptSuggestions", "Prompt suggestions", "agents", onOff, "true"),
            (
                "phone.notificationWording", "Notification wording", "notifications",
                #""control":{"kind":"page","editor":{"kind":"object","fields":[\#(field("answer", "Answer", editor: words)),\#(field("calendar", "Calendar", editor: words)),\#(field("draftReady", "Draft ready", editor: #"{"kind":"object","fields":[\#(field("title", "Title"))]}"#)),\#(field("newer", "A newer kind", editor: words))]}}"#,
                "{}"
            ),
            (
                "preferences.cardDeadlineMarginHours", "Before a deadline", "notifications",
                pills([("6 hours", "6"), ("A day", "24")]), "24"
            ),
            ("nightlyReportAccount", "Computer alerts", "notifications", #""control":{"kind":"text"}"#, "null"),
            ("agentService", "Life’s agent", "agents", onOff, "true"),
            ("agentService.requestedWorkSince", "Only work you asked for", "agents", onOff, "false"),
            ("messaging.agentReplies", "Draft replies", "agents", onOff, "true"),
            ("autoAdd", "Add to-dos by itself", "agents", onOff, "true"),
            ("todoList", "To-do list", "agents", page("backend", "App"), #"{"backend":"reminders"}"#),
            (
                "appointmentsCalendar", "Appointments", "agents", page("calendar", "Calendar"),
                #"{"account":"me@example.com","calendar":"Home"}"#
            ),
            ("pastCalendar", "Past", "agents", page("calendar", "Calendar"), "null"),
            (
                "preferences.calendarReminderMinutes", "Calendar reminder", "agents",
                pills([("Off", "0"), ("30 min", "30")]), "30"
            ),
            ("payments.payWith", "Pay with", "agents", page("app", "App"), "[]"),
        ]

        private static func page(_ key: String, _ label: String) -> String {
            #""control":{"kind":"page","editor":{"kind":"object","fields":[\#(field(key, label))]}}"#
        }

        static func view(
            _ values: [String: String], unknown: Set<String>, cloudStep: String, nightlyReport: String, needs: String
        )
            -> SettingsView?
        {
            let rows = settings.map { row in
                let isUnknown = unknown.contains(row.key)
                let value = isUnknown ? "null" : values[row.key] ?? row.value
                return """
                    {"key":"\(row.key)","label":"\(row.label)","section":"\(row.section)",\(row.shape),
                    "default":\(row.value),"value":\(value),"isChanged":\(value != row.value && !isUnknown),
                    "isUnavailable":\(isUnknown)}
                    """
            }
            return madeUp {
                try SettingsView.parsed(
                    """
                    {"sections":[],"myConversationsNeeds":"\(needs)","nightlyReport":\(nightlyReport),"settings":[\(rows.joined(separator: ","))],
                    "macSteps":[{"id":"transcription","label":"Cloud transcription","section":"pendant",
                    "status":"\(cloudStep)","canOpen":false}],
                    "macStepWords":{"button":"Set up","buttonCaption":"On your computer","statuses":{"needed":"Not set up"}}}
                    """)
            }
        }
    }
#endif
