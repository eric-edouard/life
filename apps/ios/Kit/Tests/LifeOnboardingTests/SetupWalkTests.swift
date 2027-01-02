import Foundation
import LifeOnboarding
import LifeWire
import Testing

/// Which pages the phone's setup asks, for what the computer already knows. All made up.
struct SetupWalkTests {
    /// Everything done, here and on the computer: each test undoes one thing.
    private static let ids = [
        "power", "backup", "how_far_back", "agents", "google", "pendant", "transcription", "owner_voice",
        "messaging", "health", "notifications", "location",
    ]
    private static let phone = ["health": true, "notifications": true, "location": true, "interview": true]

    private func steps(_ changed: [String: ListedSetupStep.State] = [:], without: Set<String> = []) -> SetupWalk.List {
        .steps(
            Self.ids.filter { !without.contains($0) }.map {
                ListedSetupStep(id: $0, label: $0, gain: $0, state: changed[$0] ?? .done)
            })
    }

    private func integration(
        _ id: String, _ state: String, setup: String? = nil, isAllowed: Bool = true, isUnread: Bool = false
    ) throws -> Integration {
        let group = id.hasPrefix("network:") ? "messaging" : "sources"
        let requirement =
            #"{"kind":"permission","check":"full_disk_access","done":\#(isAllowed),"isUnread":\#(isUnread)}"#
        let word = setup.map { #","setup":"\#($0)""# } ?? ""
        let json =
            #"{"id":"\#(id)","name":"\#(id)","icon":"x","privacy":"p","group":"\#(group)","state":"\#(state)","#
            + #""requirements":[\#(requirement)]\#(word)}"#
        return try JSONDecoder().decode(Integration.self, from: Data(json.utf8))
    }

    private func walk(
        _ list: SetupWalk.List, _ integrations: [Integration]? = nil, phone: [String: Bool] = phone,
        hasPendantHere: Bool = true
    ) throws -> SetupWalk {
        let known = try [
            integration("source:notes", "working"), integration("network:whatsapp", "working", setup: "connected"),
        ]
        return SetupWalk(
            list: list, integrations: integrations ?? known, phone: phone, hasPendantHere: hasPendantHere)
    }

    private func open(_ walk: SetupWalk) -> [SetupPage] { SetupPage.allCases.filter { walk.standing($0) == .open } }

    /// Regression case: ios-settings-phone-setup-row. Settings offers only this phone's own open pages.
    @Test func settingsOffersWhatIsLeftOnThisPhone() throws {
        #expect(try walk(steps(["power": .needed])).phoneLeft.isEmpty)
        var facts = Self.phone
        facts["health"] = false
        facts["location"] = nil
        #expect(try walk(steps(), phone: facts).phoneLeft == [.health])
        let declined = try walk(steps(["health": .skipped]), phone: facts)
        #expect(declined.phoneLeft.isEmpty)
        #expect(declined.next(after: nil, later: []) == nil)
    }

    @Test func nothingDoneAtTheComputerIsAskedAgain() throws {
        #expect(try open(walk(steps())).isEmpty)
        #expect(try walk(steps()).next(after: nil, later: []) == nil)
    }

    @Test(arguments: [
        ("power", SetupPage.awake), ("backup", .backup), ("how_far_back", .past),
        ("agents", .answers), ("google", .google), ("transcription", .voice), ("owner_voice", .voice),
    ])
    func eachStepOfTheComputersOpensItsOnePage(_ id: String, _ page: SetupPage) throws {
        for state in [ListedSetupStep.State.needed, .waiting, .broken] {
            #expect(try open(walk(steps([id: state]))) == [page])
        }
        // Turned off there, or unreadable now: never asked.
        #expect(try open(walk(steps([id: .skipped]))).isEmpty)
        #expect(try open(walk(steps([id: .unknown]))).isEmpty)
        // Not on this computer.
        #expect(try open(walk(steps(without: [id]))).isEmpty)
    }

    @Test func aVoiceIsKnownOnlyOnceItWasRead() throws {
        #expect(try walk(steps()).standing(.voice) == .lit)
        #expect(try walk(steps(["owner_voice": .skipped])).standing(.voice) == .skipped)
        #expect(try walk(steps(["owner_voice": .unknown])).standing(.voice) == .absent)
        #expect(try walk(steps(without: ["owner_voice"])).standing(.voice) == .absent)
    }

    @Test func thePhonesOwnPagesFollowThePhoneAlone() throws {
        for (id, page) in [
            ("health", SetupPage.health), ("notifications", .notifications), ("location", .place),
            ("interview", .plate),
        ] {
            var facts = Self.phone
            facts[id] = false
            #expect(try open(walk(steps(), phone: facts)) == [page])
            facts[id] = nil
            #expect(try open(walk(steps(), phone: facts)).isEmpty, "\(id) can't be told: not asked")
        }
    }

    /// A new phone of someone with a pendant must be offered it, or their pendant would stop being heard.
    @Test func aPendantPairedToAnotherPhoneIsOfferedHere() throws {
        let undecided = try walk(steps(), hasPendantHere: false)
        #expect(undecided.pendantState == .undecided)
        #expect(open(undecided) == [.pendant])
        #expect(undecided.standing(.voice) == .absent)

        let skipped = try walk(steps(["pendant": .skipped]), hasPendantHere: false)
        #expect(skipped.pendantState == .undecided)
        #expect(skipped.standing(.pendant) == .skipped)
        #expect(skipped.standing(.voice) == .absent)
        #expect(open(skipped).isEmpty)

        var none = try walk(steps(["transcription": .needed, "owner_voice": .needed]), hasPendantHere: false)
        none.hasNoPendant = true
        #expect(none.pendantState == .absent)
        #expect(none.standing(.pendant) == .absent)
        #expect(none.standing(.voice) == .absent)
        #expect(!none.dayPages.contains(.pendant))
        #expect(!none.dayPages.contains(.voice))
        #expect(open(none).isEmpty)

        var paired = try walk(steps(), hasPendantHere: true)
        paired.hasNoPendant = true
        #expect(paired.pendantState == .paired)
        #expect(paired.standing(.pendant) == .lit)
        #expect(paired.standing(.voice) == .lit)
    }

    @Test func telegramFollowsWhatTheComputerSaysOfIt() throws {
        func pages(_ setup: String?) throws -> SetupWalk {
            try walk(
                steps(["messaging": .needed]),
                [integration("source:notes", "working"), integration("network:telegram", "off", setup: setup)])
        }
        // Started there, signed out since, or without its keys: finished first.
        for begun in ["finish", "sign_in_again", "needs_keys", "offered"] {
            #expect(try pages(begun).standing(.chats) == .open, "\(begun)")
        }
        #expect(try pages("connected").standing(.chats) == .lit)
        #expect(try pages("off").standing(.chats) == .skipped)
        // It can't work here, an older computer, or its check failed: not shown, not asked.
        #expect(try pages(nil).chatApps.isEmpty)
        #expect(try pages(nil).standing(.chats) == .absent)
        #expect(try pages("unknown").standing(.chats) == .absent)
        #expect(try pages("a_word_of_a_later_life").standing(.chats) == .absent)
    }

    @Test func anAppBegunAtTheComputerComesFirstEvenBesideAConnectedOne() throws {
        let apps = try [
            integration("network:whatsapp", "working", setup: "connected"),
            integration("network:line", "off", setup: "offered"),
            integration("network:telegram", "off", setup: "finish"),
        ]
        let walk = try walk(steps(), apps + [integration("source:notes", "working")])
        #expect(walk.standing(.chats) == .open)
        #expect(walk.chatApps.map(\.id) == ["network:telegram", "network:whatsapp", "network:line"])
    }

    /// Regression case: setup-reads-nothing. The computer's first pass turns no source on.
    @Test func aDayPickedWithNothingToReadStillAsks() throws {
        let off = try [integration("source:notes", "off"), integration("source:imessage", "off")]
        #expect(try walk(steps(), off).standing(.past) == .open)
        #expect(try walk(steps(), off).offeredSources.map(\.id) == ["source:notes", "source:imessage"])
        // One is read: the others were left on purpose. None may be read yet: nothing to offer.
        let one = try [integration("source:notes", "connecting"), integration("source:imessage", "off")]
        #expect(try walk(steps(), one).standing(.past) == .lit)
        #expect(try walk(steps(), [integration("source:notes", "off", isAllowed: false)]).standing(.past) == .lit)
        let unread = try [integration("source:notes", "off", isAllowed: false, isUnread: true)]
        #expect(try walk(steps(), unread).offeredSources.isEmpty)
    }

    @Test func anUnreadListNeverBlocksOpenLifeAndFlagsUnresolvedHostVoice() throws {
        var facts = Self.phone
        facts["health"] = false
        let unread = SetupWalk(list: .unread, phone: facts, hasPendantHere: true)
        #expect(open(unread) == [.health])
        #expect(unread.next(after: .health, later: []) == nil)
        #expect(unread.hasUnresolvedHostVoiceOrPendant)
        #expect(
            SetupWalk(list: .older, phone: facts, hasPendantHere: true).next(
                after: nil, later: Set(SetupPage.phonePages)) == nil)
        #expect(!SetupWalk(list: .older, phone: facts, hasPendantHere: true).hasUnresolvedHostVoiceOrPendant)
        #expect(
            SetupWalk(list: .steps([]), phone: facts, hasPendantHere: true).next(
                after: nil, later: Set(SetupPage.phonePages)) == nil)
        #expect(
            !SetupWalk(list: .unread, phone: facts, hasPendantHere: false, hasNoPendant: true)
                .hasUnresolvedHostVoiceOrPendant)
        #expect(
            !SetupWalk(list: .unread, phone: facts, hasPendantHere: false, hasPendantElsewhere: true)
                .hasUnresolvedHostVoiceOrPendant)
    }

    @Test func nextAndWrapDrivePhonePagesOnlyAndIgnoreSavedHostCursors() throws {
        var facts = Self.phone
        facts["health"] = false
        facts["location"] = false
        let walk = try walk(steps(["backup": .needed, "google": .needed, "how_far_back": .needed]), phone: facts)
        // Host steps stay out of phone next/wrap even when open.
        #expect(walk.next(after: nil, later: []) == .health)
        #expect(walk.next(after: .health, later: []) == .place)
        #expect(walk.next(after: .place, later: []) == .health)
        #expect(walk.next(after: .place, later: [.health]) == nil)
        // Saved host cursors (backup/past/google) resume phone-only from the start of phonePages.
        for hostCursor in [SetupPage.backup, .past, .google, .awake, .answers, .chats] {
            #expect(!hostCursor.isPhonePage)
            #expect(walk.next(after: hostCursor, later: []) == .health)
        }
        let onlyPhonePages = walk.phoneDayPages.allSatisfy(\.isPhonePage)
        #expect(onlyPhonePages)
        // Computer moments remain optional read-only entries in dayPages when known.
        #expect(walk.dayPages.contains(.backup))
    }

    @Test func aPendantHeldByAnotherPhoneMarksPendantLitAndSkipsLocalVoiceAndPrivacy() throws {
        let onSecondPhone = SetupWalk(
            list: steps(["transcription": .needed, "owner_voice": .needed]), integrations: [], phone: Self.phone,
            hasPendantHere: false, hasPendantElsewhere: true, hasNoPendant: false,
            myConversationsNeeds: "nothing")
        #expect(onSecondPhone.standing(.pendant) == .lit)
        #expect(onSecondPhone.standing(.voice) == .absent)
        #expect(onSecondPhone.standing(.recordingPrivacy) == .absent)

        // Even if "I don't use one" was tapped, a pendant held elsewhere still keeps the pendant step lit.
        let withNoPendant = SetupWalk(
            list: steps(), integrations: [], phone: Self.phone,
            hasPendantHere: false, hasPendantElsewhere: true, hasNoPendant: true)
        #expect(withNoPendant.standing(.pendant) == .lit)
        #expect(withNoPendant.standing(.voice) == .absent)
    }

    @Test func recordingPrivacyIsItsOwnPhoneStepAfterLocalVoice() throws {
        let openPrivacy = SetupWalk(
            list: steps(), integrations: [], phone: Self.phone,
            hasPendantHere: true, myConversationsNeeds: "nothing")
        #expect(openPrivacy.standing(.voice) == .lit)
        #expect(openPrivacy.standing(.recordingPrivacy) == .open)
        #expect(openPrivacy.next(after: .voice, later: []) == .recordingPrivacy)
        #expect(openPrivacy.next(after: .voice, later: [.recordingPrivacy]) == nil)
        #expect(openPrivacy.phoneDayPages.contains(.recordingPrivacy))

        // Answered or customized marks it lit.
        let answered = SetupWalk(
            list: steps(), integrations: [], phone: Self.phone,
            hasPendantHere: true, myConversationsNeeds: "nothing", hasAnsweredRecordingPrivacy: true)
        #expect(answered.standing(.recordingPrivacy) == .lit)
        let custom = SetupWalk(
            list: steps(), integrations: [], phone: Self.phone,
            hasPendantHere: true, myConversationsNeeds: "nothing", hasCustomRecordingPrivacy: true)
        #expect(custom.standing(.recordingPrivacy) == .lit)

        // Untaught voice or missing local speech keeps recordingPrivacy absent.
        let untaught = SetupWalk(
            list: steps(["owner_voice": .needed]), integrations: [], phone: Self.phone,
            hasPendantHere: true, myConversationsNeeds: "nothing")
        #expect(untaught.standing(.recordingPrivacy) == .absent)
        let needsLocal = SetupWalk(
            list: steps(), integrations: [], phone: Self.phone,
            hasPendantHere: true, myConversationsNeeds: "local_speech")
        #expect(needsLocal.standing(.recordingPrivacy) == .absent)
    }

    @Test func loginsStepSitsRightAfterRecordingPrivacyAndSkipsCleanly() {
        var phone = Self.phone
        phone["logins"] = false
        let openLogins = SetupWalk(
            list: steps(), integrations: [], phone: phone,
            hasPendantHere: true, myConversationsNeeds: "nothing", hasAnsweredRecordingPrivacy: true)
        #expect(openLogins.standing(.logins) == .open)
        #expect(openLogins.next(after: .recordingPrivacy, later: []) == .logins)
        #expect(openLogins.next(after: .recordingPrivacy, later: [.logins]) == nil)
        #expect(openLogins.phoneDayPages.contains(.logins))
        #expect(!openLogins.phoneLeft.contains(.logins))

        phone["logins"] = true
        let savedLogins = SetupWalk(list: steps(), integrations: [], phone: phone, hasPendantHere: true)
        #expect(savedLogins.standing(.logins) == .lit)
    }

    /// The computer's password never leaves the phone it was typed on: a new one is asked for it, where he uses Unlock.
    @Test func unlockIsAskedForOnlyWhereItIsUsedAndStaysInSettings() {
        func walk(_ hasPassword: Bool?) -> SetupWalk {
            var phone = Self.phone
            (phone["logins"], phone["unlock"]) = (true, hasPassword)
            return SetupWalk(list: steps(), integrations: [], phone: phone, hasNoPendant: true)
        }
        #expect(walk(nil).standing(.unlock) == .absent && walk(true).standing(.unlock) == .lit)
        #expect(walk(false).next(after: .logins, later: []) == .unlock)
        #expect(walk(false).next(after: .logins, later: [.unlock]) == nil)
        #expect(walk(false).phoneLeft == [.unlock], "left for later, Settings still offers it")
    }
}
