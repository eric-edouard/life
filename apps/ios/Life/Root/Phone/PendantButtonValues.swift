import Incidents
import LifeThreadState
import LifeUI
import SwiftUI

/// Phone pendant state for `PendantButton`: live `CaptureStore` and `LifeThread.heyLifeBeforeEntry`.
struct PendantButtonValues: DynamicProperty {
    @Environment(CaptureStore.self) private var capture
    @Environment(LifeThread.self) private var thread
    @Environment(OnboardingStore.self) private var onboarding

    var isAvailable: Bool { onboarding.pendantState == .paired }

    var status: PendantButtonStatus {
        .init(isRecording: capture.isRecording, isListening: thread.heyLifeBeforeEntry != nil)
    }
}
