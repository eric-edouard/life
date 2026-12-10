import Foundation

public enum OnboardingStage: Hashable, Sendable {
    case pair, access(PhoneAccess), allSet
}

/// Named beats are supplied by the UI's Motion tokens; this package owns no second timing scale.
public enum OnboardingBeat: CaseIterable, Hashable, Sendable {
    case initialReveal, stageExit, stageHidden, stageSettle, pairExit, pairHidden
    case simulatedPendant, simulatedAccess, approvalSettle, approvalReset, advance, returnSettle
    case simulatedFound, simulatedPaired, simulatedFinished, declinedReset, allowPreDelay, settingsPreDelay, allSet
}
