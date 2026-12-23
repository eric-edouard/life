import LifeOnboarding
import LifeTransport
import LifeWire

/// The phone's setup as it stands now: which page is next, from what the computer and this phone say.
extension OnboardingStore {
    var walk: SetupWalk {
        let list: SetupWalk.List =
            switch life.settings.value {
            case nil: .unread
            case let view?: view.setupSteps.map { .steps($0) } ?? .older
            }
        // The thread asks the interview once setup is over.
        var phone = setupFacts(countingLeft: true)
        phone["interview"] = nil
        return SetupWalk(
            list: list, integrations: life.integrations.value?.all, phone: phone,
            hasPendantHere: capture.hasKnownPendant, hasNoPendant: record.hasNoPendant)
    }

    /// The computer's list, its apps and iPhone's own answers are in: the walk can tell what is left.
    var canPlaceWalk: Bool {
        life.settings.value != nil && life.integrations.value != nil && permissions.hasRead && permissions.hasReadHealth
    }

    /// iPhone never asked its own question on `page`: there must be another way on.
    func wasNotAsked(_ page: SetupPage) -> Bool {
        let kind: PermissionsStore.Kind? =
            switch page {
            case .health: .appleHealth
            case .notifications: .notifications
            case .place: .location
            default: nil
            }
        guard let kind, case .refused = permissions.asks[kind] else { return false }
        return true
    }

    /// The pages he left for later: not asked again in the walk, still offered at its end.
    /// A "Not now" from the setup before this one counts.
    var later: Set<SetupPage> {
        let left: [(PhoneAccess, SetupPage)] = [
            (.health, .health), (.notifications, .notifications), (.location, .place),
        ]
        return Set((record.laterPages ?? []).compactMap(SetupPage.init))
            .union(left.filter { record.skippedAccesses.contains($0.0) }.map(\.1))
    }

    /// Where to come back to, when the app closes here.
    func stands(on page: SetupPage?) { change { $0.page = page?.rawValue } }

    func leaves(_ page: SetupPage) {
        change { $0.laterPages = ($0.laterPages ?? []).filter { $0 != page.rawValue } + [page.rawValue] }
    }

    /// The memory AI by name, for a line that says who reads what.
    var memoryAI: String { life.settings.value?.aiOverview?.memory.provider ?? "Your AI" }

    /// The computer's own steps and what can be connected, read again.
    func rereadComputer() async {
        async let settings: Void = life.refreshSettings()
        async let integrations: Void = life.refreshIntegrations()
        _ = await (settings, integrations)
    }
}

/// What a phone's setup is tied to: the computer's key, or its address where it is reached directly.
extension LifeEndpoint {
    var computer: String { macLink?.mac ?? origin.absoluteString }
}
