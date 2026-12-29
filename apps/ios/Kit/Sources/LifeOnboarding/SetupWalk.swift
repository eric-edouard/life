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
    public var pendantState: PendantState { PendantState(hasKnownPendant: hasPendantHere, hasNoPendant: hasNoPendant) }

    public init(
        list: List, integrations: [Integration]? = nil, phone: [String: Bool] = [:], hasPendantHere: Bool = false,
        hasPendantElsewhere: Bool = false, hasNoPendant: Bool = false
    ) {
        (self.list, self.integrations, self.phone) = (list, integrations, phone)
        (self.hasPendantHere, self.hasPendantElsewhere, self.hasNoPendant) = (
            hasPendantHere, hasPendantElsewhere, hasNoPendant
        )
    }

    /// The walk ends only once the computer has answered with all it was asked: the list may be the one this phone kept,
    /// and without the apps the chats page would be passed over for good.
    public var canEnd: Bool {
        switch list {
        case .unread: false
        case .older: true
        case .steps: integrations != nil
        }
    }

    public func standing(_ page: SetupPage) -> Standing {
        switch page {
        case .awake: of("power")
        case .backup: of("backup")
        case .past: past
        case .answers: of("agents")
        case .google: of("google")
        case .voice: voice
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

    /// The page after `page`, or the first one: the next still to do, then any left before it that appeared meanwhile.
    /// Nil: only the day is left.
    public func next(after page: SetupPage?, later: Set<SetupPage>) -> SetupPage? {
        let all = SetupPage.allCases
        let from = page.flatMap(all.firstIndex(of:)).map { $0 + 1 } ?? 0
        return (all[from...] + all[..<from]).first { $0 != page && !later.contains($0) && standing($0) == .open }
    }

    /// The sources the computer may read now and doesn't: what the past page offers, ticked.
    public var offeredSources: [Integration] { sources.filter { $0.state == .off && !$0.needsFullDiskAccess } }

    /// The first pass at the computer turns no source on.
    public var isReadingNothing: Bool { sources.allSatisfy { $0.state == .off } }

    /// Whether the computer's own step `id` is still to do.
    public func isToDo(_ id: String) -> Bool { step(id)?.state.isToDo == true }

    /// The messaging apps the chats page shows, those begun at the computer first and ticked.
    public var chatApps: [Integration] {
        let shown = messaging.filter { $0.setup != nil }
        return shown.filter(\.isSetupBegun) + shown.filter { !$0.isSetupBegun }
    }

    /// The pages the day at the end shows: all but those that don't exist here.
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
        case false: .open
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

    /// Speech that becomes words is not yet a voice Life knows. Without a paired pendant, voice setup is absent.
    private var voice: Standing {
        guard pendantState == .paired || hasPendantElsewhere else { return .absent }
        let both = of("transcription", "owner_voice")
        return both == .lit ? of("owner_voice") : both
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
