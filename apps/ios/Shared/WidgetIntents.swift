import AppIntents
#if !WIDGET_EXTENSION
    import UIKit
#endif
import WidgetKit

// Compiled into the widget extension so the control can name them, but they only ever run in the app, which holds
// the Bluetooth link to the Pendant (`allowedExecutionTargets`).

/// The Recording control's action. It goes through `CaptureStore.request`, like Shortcuts.
struct SetRecordingIntent: SetValueIntent {
    static let title: LocalizedStringResource = "Pendant recording"
    // periphery:ignore - read by the system (AppIntent)
    static let description = IntentDescription("Pauses or resumes recording on your Pendant.")
    @available(iOS 27.0, *)
    static var allowedExecutionTargets: IntentExecutionTargets { .main }
    /// Never brings the app forward: that is what lets watchOS offer this control on the Watch (Control Center,
    /// Smart Stack, Action button), where a tap runs it here on the iPhone.
    static var supportedModes: IntentModes { .background }

    @Parameter(title: "Recording") var value: Bool

    init() {}

    #if !WIDGET_EXTENSION
        @Dependency private var capture: CaptureStore
    #endif

    func perform() async throws -> some IntentResult {
        #if !WIDGET_EXTENSION
            // The control shows pending, then the confirmed state, from what the app publishes meanwhile.
            _ = await capture.request(value ? .resume : .pause)
            // Whatever happened, show the Pendant's state rather than the optimistic flip.
            ControlCenter.shared.reloadAllControls()
        #endif
        return .result()
    }
}

/// Opens Life where he left it: the button he puts on the Lock Screen, in Control Center or on the Action button.
struct OpenLifeIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Life"
    // periphery:ignore - read by the system (AppIntent)
    static let description = IntentDescription("Opens Life.")
    @available(iOS 27.0, *)
    static var allowedExecutionTargets: IntentExecutionTargets { .main }
    // periphery:ignore - read by the system (AppIntent)
    static var supportedModes: IntentModes { .foreground }

    func perform() async throws -> some IntentResult { .result() }
}

/// Opens Life already listening, as if he had tapped the microphone in the main chat.
struct TalkToLifeIntent: AppIntent {
    static let title: LocalizedStringResource = "Talk to Life"
    // periphery:ignore - read by the system (AppIntent)
    static let description = IntentDescription("Opens Life and starts listening.")
    @available(iOS 27.0, *)
    static var allowedExecutionTargets: IntentExecutionTargets { .main }
    // periphery:ignore - read by the system (AppIntent)
    static var supportedModes: IntentModes { .foreground }
    /// His tap on the button is opening the app: the link alone, which any web page can open, never starts listening.
    @MainActor static var isOpening = false

    @MainActor
    func perform() async throws -> some IntentResult {
        #if !WIDGET_EXTENSION
            Self.isOpening = true
            if let url = URL(string: "life://open?screen=talk") { await UIApplication.shared.open(url) }
        #endif
        return .result()
    }
}
