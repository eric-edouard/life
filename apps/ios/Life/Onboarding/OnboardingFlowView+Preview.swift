import LifeWire
import LifeOnboarding
import CaptureTypes
import AVFoundation
import Capture
import Incidents
import LifeUI
import MacLink
import PendantProtocol
import ServerAPI
import SwiftUI

extension OnboardingFlowView {
    func runSimulatedPair() {
        #if DEV_VARIANT
            guard pairButtonState == .idle else { return }
            Motion.animate(Motion.onboardingButton) {
                pairButtonState = .loading
                devPairPhase = .pairing
                devPairPassedChecks = 1
            }
            flow.perform(.pair) {
                guard await flow.pause(.simulatedFound) else { return }
                Motion.animate(Motion.standard) { devPairPassedChecks = 2 }
                guard await flow.pause(.simulatedPaired) else { return }
                Motion.animate(Motion.onboardingApproved) {
                    devPairPassedChecks = 3
                    devPairPhase = .paired
                    pairButtonState = .approved
                }
                schedulePairAutoAdvance()
            }
        #endif
    }

}
