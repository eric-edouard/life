import AppIntents
import AudioPipeline
import AVFAudio
import Incidents
import LifeThreadState

/// "Ask Life", then the question when Siri asks for it: a phrase can't hold his words. It works on every iOS and build
/// Life runs on, where Siri AI's tools (`SiriIntents.swift`) need iOS 27.3 and are ignored by Apple on an over-the-air
/// or public build. The same ask, switch (`phone.siri`) and unlocked iPhone as theirs.
struct AskLifeShortcutIntent: AppIntent {
    static let title: LocalizedStringResource = "Ask Life a Question"
    // periphery:ignore - read by the system (AppIntent)
    static let description = IntentDescription("Asks Life something, or to do something, as if you wrote it in Life.")
    // periphery:ignore - read by the system (AppIntent)
    static var authenticationPolicy: IntentAuthenticationPolicy { .requiresLocalDeviceAuthentication }
    static var supportedModes: IntentModes { .background }
    static var parameterSummary: some ParameterSummary { Summary("Ask Life \(\.$question)") }

    @Parameter(title: "Question", requestValueDialog: "What do you want to ask Life?")
    var question: String

    @Dependency private var life: LifeStore

    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let answer = await SiriLife(api: life.api).ask(question) { await SiriHearing.isHeard() }
        return .result(value: answer, dialog: "\(answer)")
    }
}

/// Whether the Pendant would record what Siri says on this phone.
enum SiriHearing {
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
