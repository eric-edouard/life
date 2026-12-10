import LifeWire

enum OnboardingVisualKind: Hashable {
    case pair
    case access(PhoneAccess)
    case allSet
}
