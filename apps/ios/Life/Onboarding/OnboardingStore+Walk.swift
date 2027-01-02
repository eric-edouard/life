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
        var phone = setupFacts
        phone["interview"] = nil
        phone["logins"] = life.vault.status?.logins.map { $0 > 0 }
        phone["unlock"] = hasUnlockPassword
        let hasPendantElsewhere =
            reportedPendant?.place(
                isConnectedHere: capture.isConnectedHere, hasKnownPendant: capture.hasKnownPendant
            ).isElsewhere == true
        let defaultPrivacy = RecordingPrivacy(myConversations: false, keepsAudio: true)
        let hasCustomRecordingPrivacy =
            life.settings.value?.recordingPrivacy.map { $0 != defaultPrivacy } ?? false
        return SetupWalk(
            list: list, integrations: life.integrations.value?.all, phone: phone,
            hasPendantHere: capture.hasKnownPendant, hasPendantElsewhere: hasPendantElsewhere,
            hasNoPendant: record.hasNoPendant,
            myConversationsNeeds: life.settings.value?.myConversationsNeeds,
            hasCustomRecordingPrivacy: hasCustomRecordingPrivacy,
            hasAnsweredRecordingPrivacy: record.hasAnsweredRecordingPrivacy == true)
    }

    /// Whether this phone keeps what Unlock needs, asked only where he uses it: nil while its switch is off or unread.
    private var hasUnlockPassword: Bool? {
        guard PhoneServices.canUnlockComputer else { return nil }
        return switch life.vault.unlockStatus(life.settings.value) {
        case .ready: true
        case .noPassword: false
        default: nil
        }
    }

    /// This phone's own permission reads are in: the phone-only walk can be placed without waiting for the host.
    var canPlaceWalk: Bool {
        permissions.hasRead && permissions.hasReadHealth && life.vault.status != nil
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
    var later: Set<SetupPage> { Set((record.laterPages ?? []).compactMap(SetupPage.init)) }

    /// Where to come back to, when the app closes here.
    func stands(on page: SetupPage?) { change { $0.page = page?.rawValue } }

    func leaves(_ page: SetupPage) {
        change { $0.laterPages = ($0.laterPages ?? []).filter { $0 != page.rawValue } + [page.rawValue] }
    }

    /// The memory AI by name, for a line that says who reads what.
    var memoryAI: String? { life.settings.value?.aiOverview?.memory.configuredProvider }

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
