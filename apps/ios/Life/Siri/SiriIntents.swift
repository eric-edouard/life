import AppIntents
import AudioPipeline
import AVFAudio
import Incidents
import LifeThreadState
import LifeUI
import LifeWire
import UIKit

// Siri's tools came with iOS 27.3's SDK: a build on an older Xcode (GitHub's runners) leaves them out.
#if canImport(AppIntents, _version: 301.2.12.2)
    // Life inside Siri AI (the owner's yes of 17 Dec 2026): the tools Apple's model may call. Their words, answers
    // and errors pass through Apple's software, its private cloud included, only while `phone.siri` is on (`SiriLife`;
    // SECURITY.md, "What leaves the Mac"). Each requires his iPhone itself unlocked (`requiresLocalDeviceAuthentication`, never an unlocked Watch beside it): Ask Life is his ask
    // of Life, which may act on it as on any (the owner's ruling of 19 Dec 2026, "Require unlocked"); one intent can't tell a
    // question from an act, so a locked phone asks nothing. None sends itself. While an app has tools, Siri leaves its App
    // Shortcuts (`LifeShortcuts`) to Spotlight, the Action button and controls.

    /// "Ask Life when the plumber is coming."
    @available(iOS 27.3, *)
    @AppIntent(.tool)
    struct AskLifeIntent: AppIntent {
        static let title: LocalizedStringResource = "Ask Life"
        // periphery:ignore - read by the system (AppIntent)
        static let description = IntentDescription(
            "Asks Life something about the person’s own life, or to do something in it: their plans, people, messages, promises, to-dos and past. Life answers, or does it as it would if they asked in the app."
        )
        // periphery:ignore - read by the system (AppIntent)
        static var authenticationPolicy: IntentAuthenticationPolicy { .requiresLocalDeviceAuthentication }
        static var supportedModes: IntentModes { .background }
        static var parameterSummary: some ParameterSummary { Summary("Ask Life \(\.$question)") }

        @Parameter(
            title: "Question",
            description: "The person’s question or request, in their own words and language, unchanged.",
            requestValueDialog: "What do you want to ask Life?")
        var question: String

        @Dependency private var life: LifeStore

        func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
            let answer = await SiriLife(api: life.api).ask(question) { await SiriHearing.isHeard() }
            return .result(value: answer, dialog: "\(answer)")
        }
    }

    /// "Tell Life the boiler code is under the sink."
    @available(iOS 27.3, *)
    @AppIntent(.tool)
    struct RememberInLifeIntent: AppIntent {
        static let title: LocalizedStringResource = "Remember in Life"
        // periphery:ignore - read by the system (AppIntent)
        static let description = IntentDescription(
            "Keeps something the person tells Life to remember. Not for reminders, messages or changes.")
        // periphery:ignore - read by the system (AppIntent)
        static var authenticationPolicy: IntentAuthenticationPolicy { .requiresLocalDeviceAuthentication }
        static var supportedModes: IntentModes { .background }
        static var parameterSummary: some ParameterSummary { Summary("Tell Life to remember \(\.$words)") }

        @Parameter(
            title: "Words", description: "What to remember, in the person’s own words and language, unchanged.",
            requestValueDialog: "What should Life remember?")
        var words: String

        @Dependency private var life: LifeStore

        func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
            let done = try await SiriLife(api: life.api).remember(words) { shown in
                try await requestConfirmation(actionName: .add, dialog: "Life will remember: \(shown)")
            }
            return .result(value: done, dialog: "\(done)")
        }
    }

    /// "Tell Life to remind me about the plan Friday."
    @available(iOS 27.3, *)
    @AppIntent(.tool)
    struct AddLifeReminderIntent: AppIntent {
        static let title: LocalizedStringResource = "Add a Reminder in Life"
        // periphery:ignore - read by the system (AppIntent)
        static let description = IntentDescription(
            "Adds one reminder to the person’s to-do list in Life. It can’t change or remove one.")
        // periphery:ignore - read by the system (AppIntent)
        static var authenticationPolicy: IntentAuthenticationPolicy { .requiresLocalDeviceAuthentication }
        static var supportedModes: IntentModes { .background }
        static var parameterSummary: some ParameterSummary {
            Summary("Remind me in Life about \(\.$about) on \(\.$day)")
        }

        @Parameter(
            title: "About", description: "What to be reminded of, in the person’s own words and language.",
            requestValueDialog: "What should Life remind you about?")
        var about: String
        @Parameter(
            title: "Day", description: "The day, with a time only if the person gave one. None if they gave no day.")
        var day: DateComponents?

        @Dependency private var life: LifeStore

        func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
            let reminder: SiriReminder
            do {
                reminder = try SiriReminder(title: about, due: day)
            } catch {
                return .result(value: error.line, dialog: "\(error.line)")
            }
            let done = try await SiriLife(api: life.api).remind(reminder) { shown in
                try await requestConfirmation(actionName: .add, dialog: "Add to your list: \(shown)")
            }
            return .result(value: done, dialog: "\(done)")
        }
    }

    /// "Show me Marta in Life": their card (`LifePersonEntity`).
    @available(iOS 27.3, *)
    @AppIntent(.tool)
    struct ShowLifePersonIntent: AppIntent {
        static let title: LocalizedStringResource = "Show a Person in Life"
        // periphery:ignore - read by the system (AppIntent)
        static let description = IntentDescription(
            "Shows a card for someone close to the person: how close they are and when they last wrote or spoke.")
        // periphery:ignore - read by the system (AppIntent)
        static var authenticationPolicy: IntentAuthenticationPolicy { .requiresLocalDeviceAuthentication }
        static var supportedModes: IntentModes { .background }
        static var parameterSummary: some ParameterSummary { Summary("Show \(\.$person) in Life") }

        @Parameter(title: "Person", description: "The person to show.")
        var person: LifePersonEntity

        /// Picked from Siri's list, they are a name alone: the card needs the rest.
        func perform() async throws -> some IntentResult & ReturnsValue<LifePersonEntity> {
            .result(value: await LifePersonQuery().shown(person.id) ?? person)
        }
    }

    /// "Open Marta in Life", and a tap on their card: their page in the app.
    @available(iOS 27.3, *)
    @AppIntent(.tool)
    struct OpenLifePersonIntent: OpenIntent {
        static let title: LocalizedStringResource = "Open a Person in Life"
        // periphery:ignore - read by the system (AppIntent)
        static let description = IntentDescription("Opens the person’s page in the Life app.")
        // periphery:ignore - read by the system (AppIntent)
        static var authenticationPolicy: IntentAuthenticationPolicy { .requiresLocalDeviceAuthentication }

        @Parameter(title: "Person", description: "The person whose page to open.")
        var target: LifePersonEntity

        @Dependency private var life: LifeStore

        @MainActor
        func perform() async throws -> some IntentResult {
            // The same door as a notification's link, bound to the Life that named them.
            let paired = life.pairedLife?.target
            if let url = OwnerRequestNotification.deepLink(
                ref: target.id, life: paired?.origin.absoluteString, client: paired?.clientID)
            {
                await UIApplication.shared.open(url)
            }
            return .result()
        }
    }

    /// Whether the Pendant would record what Siri says on this phone.
    private enum SiriHearing {
        /// A route that can't be read counts as aloud. A hands-free link is a car's as often as a headset's, so its name
        /// decides, as for any Bluetooth speaker.
        static func isHeard() -> Bool {
            guard PendantSnapshot.load()?.mayBeRecording == true else { return false }
            let outputs = AVAudioSession.sharedInstance().currentRoute.outputs.map { output in
                (
                    type: output.portType == .bluetoothHFP
                        ? AVAudioSession.Port.bluetoothA2DP.rawValue : output.portType.rawValue,
                    name: output.portName
                )
            }
            return outputs.isEmpty || PlaybackQuiet.isOutLoud(outputs)
        }
    }
#endif
