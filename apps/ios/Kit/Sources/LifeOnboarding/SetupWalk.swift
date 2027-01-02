import LifeWire

/// Which pages the phone's setup shows, from what is true on the computer and on this phone now. It remembers nothing and
/// guesses nothing: a fact that couldn't be read never asks a person to do a thing again.
public struct SetupWalk: Equatable, Sendable {
    /// The computer's list as this phone last read it. Not read yet is never taken for an older computer.
    public enum List: Equatable, Sendable {
        case unread
        /// Read, from a computer whose Life has no list yet.
        case older
        case steps([ListedSetupStep])
    }

    public enum Standing: Equatable, Sendable {
        /// To do.
        case open
        /// It works: the finale lights it.
        case lit
        /// Turned off, or said not to be needed.
        case skipped
        /// Doesn't exist here, or can't be told.
        case absent
    }

    public var list: List
    /// `read_integrations`; nil until read.
    public var integrations: [Integration]?
    /// What only this phone can tell of, by step id: done or not, absent when it can't tell.
    public var phone: [String: Bool]
    public var hasPendantHere: Bool
    public var hasPendantElsewhere: Bool
    public var hasNoPendant: Bool
    /// `SettingsView.myConversationsNeeds`: `"nothing"` when recording privacy can be offered in setup.
    public var myConversationsNeeds: String?
    public var hasCustomRecordingPrivacy: Bool
    public var hasAnsweredRecordingPrivacy: Bool
    public var pendantState: PendantState { PendantState(hasKnownPendant: hasPendantHere, hasNoPendant: hasNoPendant) }

    public init(
        list: List, integrations: [Integration]? = nil, phone: [String: Bool] = [:], hasPendantHere: Bool = false,
        hasPendantElsewhere: Bool = false, hasNoPendant: Bool = false,
        myConversationsNeeds: String? = nil, hasCustomRecordingPrivacy: Bool = false,
        hasAnsweredRecordingPrivacy: Bool = false
    ) {
        (self.list, self.integrations, self.phone) = (list, integrations, phone)
        (self.hasPendantHere, self.hasPendantElsewhere, self.hasNoPendant) = (
            hasPendantHere, hasPendantElsewhere, hasNoPendant
        )
        (self.myConversationsNeeds, self.hasCustomRecordingPrivacy, self.hasAnsweredRecordingPrivacy) = (
            myConversationsNeeds, hasCustomRecordingPrivacy, hasAnsweredRecordingPrivacy
        )
    }

    /// Host unread while voice or pendant facts still depend on the computer: show a non-blocking offline retry.
    public var hasUnresolvedHostVoiceOrPendant: Bool {
        list == .unread && !hasNoPendant && (hasPendantHere || !hasPendantElsewhere)
    }

    public func standing(_ page: SetupPage) -> Standing {
        switch page {
        case .awake: of("power")
        case .backup: of("backup")
        case .past: past
        case .answers: of("agents")
        case .google: of("google")
        case .voice: voice
        case .recordingPrivacy: recordingPrivacy
        case .logins: onPhone("logins")
        case .unlock: onPhone("unlock")
        case .chats: chats
        case .health: onPhone("health")
        case .notifications: onPhone("notifications")
        case .place: onPhone("location")
        case .plate: onPhone("interview")
        case .pendant:
            if hasPendantElsewhere {
                .lit
            } else {
                switch pendantState {
                case .paired: .lit
                case .absent: .absent
                case .undecided: step("pendant")?.state == .skipped ? .skipped : .open
                }
            }
        }
    }

    /// `page` came on since `was`: worth a small celebration.
    public func lights(_ page: SetupPage, since was: SetupWalk) -> Bool {
        was.standing(page) == .open && standing(page) == .lit
    }

    /// The next phone page still to do after `page` (wrapping within `phonePages`), skipping `later`.
    /// Saved host cursors are ignored and start from the beginning of `phonePages`. Nil: only the day finale is left.
    public func next(after page: SetupPage?, later: Set<SetupPage>) -> SetupPage? {
        let all = SetupPage.phonePages
        let from = page.flatMap(all.firstIndex(of:)).map { $0 + 1 } ?? 0
        return (all[from...] + all[..<from]).first { $0 != page && !later.contains($0) && standing($0) == .open }
    }

    /// The sources the computer may read now and doesn't: what the past page offers, ticked.
    public var offeredSources: [Integration] {
        sources.filter { $0.state == .off && !$0.needsFullDiskAccess && !$0.isFullDiskAccessUnread }
    }

    /// The first pass at the computer turns no source on.
    public var isReadingNothing: Bool { sources.allSatisfy { $0.state == .off } }

    /// Whether the computer's own step `id` is still to do.
    public func isToDo(_ id: String) -> Bool { step(id)?.state.isToDo == true }

    /// The messaging apps the chats page shows, those begun at the computer first and ticked.
    public var chatApps: [Integration] {
        let shown = messaging.filter { $0.setup != nil }
        return shown.filter(\.isSetupBegun) + shown.filter { !$0.isSetupBegun }
    }

    /// This phone's setup still to do, those left for later included: what Settings offers to open again.
    /// Excludes optional `.logins` so existing users without saved logins aren't nudged to finish phone setup.
    public var phoneLeft: [SetupPage] {
        SetupPage.phonePages.filter { $0 != .logins && standing($0) == .open }
    }

    /// The phone pages shown on the top progress track: only non-absent phone pages.
    public var phoneDayPages: [SetupPage] { SetupPage.phonePages.filter { standing($0) != .absent } }

    /// The pages the day at the end shows: phone pages plus optional read-only computer moments when known.
    public var dayPages: [SetupPage] { SetupPage.allCases.filter { standing($0) != .absent } }

    private var steps: [ListedSetupStep] { if case .steps(let steps) = list { steps } else { [] } }
    private func step(_ id: String) -> ListedSetupStep? { steps.first { $0.id == id } }

    /// A page of one or two of the computer's steps: open while one is to do.
    private func of(_ ids: String...) -> Standing {
        let states = ids.compactMap { step($0)?.state }
        if states.contains(where: \.isToDo) { return .open }
        if states.contains(.done) || states.contains(.working) { return .lit }
        return states.contains(.skipped) ? .skipped : .absent
    }

    private func onPhone(_ id: String) -> Standing {
        switch phone[id] {
        case true: .lit
        case false: step(id)?.state == .skipped ? .skipped : .open
        case nil: .absent
        }
    }

    private var sources: [Integration] {
        (integrations ?? []).filter { $0.id.hasPrefix("source:") && $0.isHiddenInSetup != true }
    }

    /// A day picked is not enough: something must be read.
    private var past: Standing {
        let picked = of("how_far_back")
        guard picked == .lit, !offeredSources.isEmpty, isReadingNothing else { return picked }
        return .open
    }

    /// Speech that becomes words is not yet a voice Life knows. Only a local pendant requires speech and voice.
    private var voice: Standing {
        guard pendantState == .paired else { return .absent }
        let both = of("transcription", "owner_voice")
        return both == .lit ? of("owner_voice") : both
    }

    /// Offered as its own step right after voice is taught on a local pendant, when no custom choice is saved yet.
    private var recordingPrivacy: Standing {
        guard pendantState == .paired, voice == .lit else { return .absent }
        if hasCustomRecordingPrivacy || hasAnsweredRecordingPrivacy { return .lit }
        return myConversationsNeeds == "nothing" ? .open : .absent
    }

    private var messaging: [Integration] { (integrations ?? []).filter { $0.group == .messaging } }

    private var chats: Standing {
        let apps = messaging.compactMap(\.setup)
        if messaging.contains(where: \.isSetupBegun) { return .open }
        if apps.contains(.connected) { return .lit }
        if step("messaging")?.state == .skipped { return .skipped }
        if apps.contains(.offered) { return .open }
        return apps.contains(.off) ? .skipped : .absent
    }
}

extension ListedSetupStep.State {
    public var isToDo: Bool { self == .needed || self == .waiting || self == .broken }
}

extension Integration {
    /// Begun at the computer, or lost since: its setup is finished before another is offered.
    public var isSetupBegun: Bool { setup == .finish || setup == .signInAgain || setup == .needsKeys }
}
