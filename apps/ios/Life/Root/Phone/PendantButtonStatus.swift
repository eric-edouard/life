import LifeThreadState
import LifeUI
import SwiftUI

/// Phone pendant state for `PendantButton`: live `CaptureStore` and `LifeThread.heyLifeBeforeEntry`.
struct PendantButtonStatus: DynamicProperty {
    @Environment(CaptureStore.self) private var capture
    @Environment(LifeThread.self) private var thread
    @Environment(OnboardingStore.self) private var onboarding

    var isAvailable: Bool { onboarding.pendantState == .paired }

    var dotColor: Color? {
        if thread.heyLifeBeforeEntry != nil { return Palette.ai }
        return capture.isRecording ? Palette.fg : nil
    }

    var accessibilityLabel: String {
        thread.heyLifeBeforeEntry != nil
            ? "Pendant, listening to Hey Life"
            : capture.isRecording ? "Pendant, recording" : "Pendant, not recording"
    }
}
