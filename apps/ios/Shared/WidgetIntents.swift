import AppIntents
import LifeWire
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

/// Opens Life on the pendant pairing screen from a control when no pendant is paired.
struct OpenPairPendantIntent: AppIntent {
    static let title: LocalizedStringResource = "Pair a pendant"
    static let isDiscoverable = false
    @available(iOS 27.0, *)
    static var allowedExecutionTargets: IntentExecutionTargets { .main }
    // periphery:ignore - read by the system (AppIntent)
    static var supportedModes: IntentModes { .foreground }

    @MainActor
    func perform() async throws -> some IntentResult {
        #if !WIDGET_EXTENSION
            if let url = URL(string: "life://open?screen=pendant/pair") { await UIApplication.shared.open(url) }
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

/// "Later" on the Home Screen widget's card: the app's own Later, in the app, for the Life the card came from only.
struct HomeLaterIntent: AppIntent {
    static let title: LocalizedStringResource = "Remind me later"
    static let isDiscoverable = false
    @available(iOS 27.0, *)
    static var allowedExecutionTargets: IntentExecutionTargets { .main }
    // periphery:ignore - read by the system (AppIntent)
    static var supportedModes: IntentModes { .background }

    @Parameter(title: "Card") var ref: String
    @Parameter(title: "Life") var origin: String
    @Parameter(title: "Phone") var clientID: String?

    init() {
        // iOS makes it empty, then fills in the parameters.
    }

    init(ref: String, of glance: HomeGlance) {
        (self.ref, origin, clientID) = (ref, glance.origin, glance.clientID)
    }

    #if !WIDGET_EXTENSION
        @Dependency private var life: LifeStore
    #endif

    func perform() async throws -> some IntentResult {
        #if !WIDGET_EXTENSION
            await life.laterFromHome(ref, stamp: PairingStamp(life: origin, client: clientID))
        #endif
        return .result()
    }
}

/// The Home Screen widget's next event, opened through the app: a widget's link opens nothing but its own app, and a
/// link of Life's that led to Calendar or Maps would let any web page send him there.
struct OpenNextEventIntent: AppIntent {
    static let title: LocalizedStringResource = "Open my next event"
    static let isDiscoverable = false
    @available(iOS 27.0, *)
    static var allowedExecutionTargets: IntentExecutionTargets { .main }
    // periphery:ignore - read by the system (AppIntent)
    static var supportedModes: IntentModes { .foreground }

    @Parameter(title: "Directions") var isForDirections: Bool

    init() {
        // iOS makes it empty, then fills in the parameters.
    }

    init(isForDirections: Bool) { self.isForDirections = isForDirections }

    #if !WIDGET_EXTENSION
        @Dependency private var life: LifeStore
    #endif

    func perform() async throws -> some IntentResult {
        #if !WIDGET_EXTENSION
            await life.openNextEvent(forDirections: isForDirections)
        #endif
        return .result()
    }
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
