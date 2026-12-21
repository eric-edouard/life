import AppIntents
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

/// Cancels an active local "Hey Life" wake-word request directly from the Lock Screen or Dynamic Island Live Activity.
struct CancelHeyLifeIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Cancel Hey Life"
    // periphery:ignore - read by the system (AppIntent)
    static let description = IntentDescription("Stops listening and cancels the active Hey Life request.")
    @available(iOS 27.0, *)
    static var allowedExecutionTargets: IntentExecutionTargets { .main }
    static var supportedModes: IntentModes { .background }

    @Parameter(title: "Ask") var askID: String

    init() { self.askID = "" }
    init(askID: String) { self.askID = askID }

    #if !WIDGET_EXTENSION
        @Dependency private var life: LifeStore
    #endif

    func perform() async throws -> some IntentResult {
        #if !WIDGET_EXTENSION
            if let id = UUID(uuidString: askID) {
                await MainActor.run {
                    life.thread.cancelHeyLife(ask: id)
                }
            }
        #endif
        return .result()
    }
}
