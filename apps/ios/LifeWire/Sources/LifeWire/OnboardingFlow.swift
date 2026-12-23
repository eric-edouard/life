/// Where the phone's setup stands: pairing, one page of the walk, or the day played back at its end.
public enum OnboardingStage: Hashable, Sendable {
    case pair, page(SetupPage), day
}

/// Named beats are supplied by the UI's Motion tokens; this package owns no second timing scale.
public enum OnboardingBeat: CaseIterable, Hashable, Sendable {
    case initialReveal, stageExit, stageHidden, stageSettle
    case declinedReset, allowPreDelay, settingsPreDelay, allSet
}
