public enum OnboardingStage: Hashable, Sendable {
    case pair, access(PhoneAccess), allSet
}

/// Named beats are supplied by the UI's Motion tokens; this package owns no second timing scale.
public enum OnboardingBeat: CaseIterable, Hashable, Sendable {
    case initialReveal, stageExit, stageHidden, stageSettle, pairExit, pairHidden
    case approvalSettle, approvalReset, advance, returnSettle
    case pairSettle, declinedReset, allowPreDelay, settingsPreDelay, allSet
}
