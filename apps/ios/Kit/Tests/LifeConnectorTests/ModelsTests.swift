@testable import LifeTransport
@testable import LifeWire
import Foundation
import Testing

import UserNotifications
import Wire

private func decoded<V: Decodable>(_ type: V.Type, _ text: String) throws -> V {
    try JSONDecoder.wire.decode(type, from: Data(text.utf8))
}

/// What Life's server tests wrote (`fixtures/wire/life/`) read with the phone's models: a read that changes shape fails
/// there first, then here, naming the model.

/// A plan's start is its filled answer whatever order its asker sent; a card with no roles keeps its order; its steps
/// draw whatever `isPlan` says.
@Test func aPlanStartsFirstAndDrawsItsStepsWhateverItsMarker() throws {
    let card = { (isPlan: Bool, options: String) in
        try decoded(
            RequestForOwner.self,
            #"{"group":"agent question","ref":"d","cardVersion":"0000000000000000","title":"Mend it","question":"Start?","asker":"a","isPlan":\#(isPlan),"options":\#(options),"plan":[{"text":"Ask","by":"agent"},{"text":"Pay","by":"someone"}],"clips":[],"likelyPeople":[],"links":[]}"#
        )
    }
    let reversed = try card(
        false,
        #"[{"id":"no","label":"Not this plan","role":"decline"},{"id":"go","label":"Start the plan","role":"start"}]"#)
    #expect(reversed.optionsInOrder.map(\.id) == ["go", "no"] && reversed.filled?.id == "go")
    #expect(reversed.planSteps.map(\.by) == [.agent, .unknown])
    #expect(reversed.planSteps.map(\.spoken) == ["The agent: Ask", "Pay"])
    let plain = try card(true, #"[{"id":"b","label":"B"},{"id":"a","label":"A"}]"#)
    #expect(plain.optionsInOrder.map(\.id) == ["b", "a"])
}

/// Decision 75: his words on a card go to whoever hears them, never "Send"; Life's own question, or one he asked
/// through his own app, is told to Life.
@Test func aCardsAnswerNamesWhoHearsHisWords() throws {
    let inbox = try decoded(
        Inbox.self,
        withOptionRoles(
            wireText("life/read_pending_owner_requests.json"),
            ["start": .start, "organization": .organization, "later": .later, "not-yet": .notYet]))
    let agents = try decoded(RegisteredAgents.self, wireText("life/read_registered_agents.json")).agents
    #expect(agents.map(\.role) == [nil, nil])
    let held = try #require(inbox.requestsForOwner.first { $0.agent == agents[0].id })
    #expect(!held.isLifesOwn)
    #expect(held.ownWordsTitle == "Tell the agent…")
    let match: RequestForOwner? = inbox.requestsForOwner.first(where: \.isLifesOwn)
    let lifes = try #require(match)
    #expect(lifes.isLifesOwn)
    #expect(lifes.ownWordsTitle == "Ask Life…")
    let other = try #require(inbox.requestsForOwner.first { $0.agent == nil && !$0.isLifesOwn })
    #expect(other.ownWordsTitle == "Tell the agent…")
    var fields = try #require(
        JSONSerialization.jsonObject(
            with: Data(
                withOptionRoles(
                    wireText("life/read_pending_owner_requests.json"),
                    ["start": .start, "organization": .organization, "later": .later, "not-yet": .notYet]
                ).utf8)) as? [String: Any])
    var first = try #require((fields["requestsForOwner"] as? [[String: Any]])?.first)
    first["asker"] = "owner"
    fields["requestsForOwner"] = [first]
    let owners = try decoded(
        Inbox.self, try #require(String(bytes: try JSONSerialization.data(withJSONObject: fields), encoding: .utf8)))
    #expect(owners.requestsForOwner[0].isLifesOwn)
    #expect(owners.requestsForOwner[0].ownWordsTitle == "Ask Life…")
}

/// An ask with no matter of its own is on the first matter it rides on; one from a Life that sends neither is on none.
@Test func anAskIsOnItsOwnMatterElseTheFirstItRidesOn() throws {
    var fields = try #require(
        JSONSerialization.jsonObject(
            with: Data(
                withOptionRoles(
                    wireText("life/read_pending_owner_requests.json"),
                    ["start": .start, "organization": .organization, "later": .later, "not-yet": .notYet]
                ).utf8)) as? [String: Any])
    var first = try #require((fields["requestsForOwner"] as? [[String: Any]])?.first)
    first["matter"] = nil
    first["ridesOn"] = ["observations": 0, "matters": 2, "pages": 0, "matterIds": ["m1", "m2"]]
    var older = first
    older["ridesOn"] = ["observations": 0, "matters": 0, "pages": 0]
    fields["requestsForOwner"] = [first, older]
    let inbox = try decoded(
        Inbox.self, String(decoding: try JSONSerialization.data(withJSONObject: fields), as: UTF8.self))
    #expect(inbox.requestsForOwner.map(\.matterID) == ["m1", nil])
}

/// His words go with the option he picked that takes them, and with none when he answered in general ("Tell the
/// agent…"): a general reply never submits an option's meaning ("Paid another way").
@Test func hisWordsGoWithThePickedOptionOrNone() throws {
    let inbox = try decoded(
        Inbox.self,
        withOptionRoles(
            wireText("life/read_pending_owner_requests.json"),
            ["start": .start, "organization": .organization, "later": .later, "not-yet": .notYet]))
    let card = try #require(inbox.requestsForOwner.first { $0.options.contains { $0.takes == .note } })
    let note = try #require(card.options.first { $0.takes == .note })
    #expect(
        card.answer(words: "Not yet")
            == AnswerRequest(ref: card.ref, options: [], note: "Not yet", cardVersion: card.cardVersion))
    #expect(
        card.answer(words: "By bank", option: note.id)
            == AnswerRequest(ref: card.ref, options: [note.id], note: "By bank", cardVersion: card.cardVersion))
    #expect(
        card.answer(words: "x", option: "no such")
            == AnswerRequest(ref: card.ref, options: [], note: "x", cardVersion: card.cardVersion))
    let two =
        #"{"ref":"dec_2","cardVersion":"0000000000000000","group":"agent question","title":"t","question":"q","asker":"a","options":[{"id":"cash","label":"Paid in cash","takes":"note"},{"id":"bank","label":"Paid by bank","takes":"note"},{"id":"step","label":"It’s done","ends":"step"},{"id":"all","label":"Drop it","ends":"matter"}],"clips":[],"likelyPeople":[],"links":[]}"#
    let request = try JSONDecoder().decode(RequestForOwner.self, from: Data(two.utf8))
    #expect(request.answer(words: "On Tuesday", option: "bank")?.options == ["bank"])
    #expect(request.options.map(\.label) == ["Paid in cash", "Paid by bank", "It’s done", "Drop it"])
    #expect(request.options.compactMap(\.ends) == [.step, .matter])
}

@Test func aValueOrAFieldLifeAddsNeverBreaksARead() throws {
    let text = #"""
        {"matters":[{"id":"m","name":"New kind","status":"on_ice","needsYou":false,"something":{"new":true},
        "nextStep":{"kind":"wait_robot","text":"t"},"goal":{"by":"a_new_one","text":"g"}}]}
        """#
    let row = try #require(try decoded(MatterRows.self, text).matters.first)
    #expect(row.status == .unknown)
    #expect(row.nextStep?.kind == .unknown)
    #expect(row.goal?.by == .unknown)
}

@Test func aParkedOrDoneProjectsMattersAreParked() throws {
    let text = #"""
        {"matters":[
        {"id":"a","name":"A","status":"moving","important":true,"project":{"id":"p","name":"P","status":"waiting"}},
        {"id":"b","name":"B","status":"moving","project":{"id":"q","name":"Q","status":"parked"}},
        {"id":"c","name":"C","status":"moving","project":{"id":"r","name":"R","status":"done"}},
        {"id":"d","name":"D","status":"moving","project":{"id":"s","name":"S","status":"on_ice"}}]}
        """#
    let list = try decoded(MatterRows.self, text)
    #expect(list.matters.map(\.isParked) == [false, true, true, false])
    #expect(list.matters[0].project?.status.isUnderway == true)
    #expect(list.matters[3].project?.status == .unknown)
}

@Test func aRowCarriesLifesWordThatItNeedsHim() throws {
    let list = try decoded(MatterRows.self, wireText("life/read_matters.json"))
    #expect(list.matters.map(\.needsYou) == [true, false, true])
}

@Test func theActionsResultsDecode() throws {
    let sent = try decoded(AnswerResult.self, wireText("life/answer_request_for_owner_sent.json"))
    #expect(sent.send?.state == .sent)
    #expect(sent.send?.to == "Kit Moreau")
    #expect(sent.asker?.told == "on_its_next_poll")
    let notSent = try decoded(AnswerResult.self, wireText("life/answer_request_for_owner_not_sent.json"))
    #expect(notSent.send?.state == .notSent)
    #expect(notSent.send?.canRetry == true)
    let found = try decoded(AnswerResult.self, wireText("life/answer_request_for_owner_new_matter_started.json"))
    #expect(found.start?.state == .started)
    #expect(found.start?.stages?.count == 3)
    // "I've paid": Life's look, seen or not found yet, beside the answer.
    let looks: [(String, RequestForOwner.DoneSeen.State)] = [
        ("answer_request_for_owner_done_seen", .seen), ("answer_request_for_owner_not_found", .notFound),
    ]
    for (file, state) in looks {
        let text = try wireText("life/\(file).json")
        #expect(try decoded(AnswerResult.self, text).send == nil)
        #expect(try decoded(AnswerResult.self, text).doneSeen?.state == state)
        // A look that saw nothing sure leaves the ask open; the phone keeps it unsettled.
        #expect(try decoded(AnswerResult.self, text).leavesOpen == (state != .seen))
        // …so his tap on it is not confirmed (`isConfirmed`), and the card's buttons stay.
        let answered = ActionState<ActionProof>.succeeded(.answered(try decoded(AnswerResult.self, text)), steps: [])
        #expect(answered.isConfirmed(isSend: false) == (state == .seen))
    }
    let started = try decoded(AgentChangeResult.self, wireText("life/change_registered_agent_started.json"))
    #expect(started.state == .started)
    #expect(started.stages?.map(\.stage) == ["agent_service_accepted", "session_open", "turn_begun"])
    let refused = try decoded(AgentChangeResult.self, wireText("life/change_registered_agent_not_started.json"))
    #expect(refused.state == .notStarted)
    #expect(refused.failed?.stage == "agent_service_accepted")
    #expect(refused.runtime == "claude")
    #expect(refused.nothingRunning == true)
    let named = #"{"ref":"voice:v1","kind":"voice","changed":{"voices":3,"conversations":2}}"#
    #expect(try decoded(AnswerResult.self, named).changed?.voices == 3)
    #expect(try decoded(AnswerResult.self, named).changed?.conversations == 2)
    let future = #"{"action":"x","state":"a_new_state","stages":[{"stage":"s","extra":1}]}"#
    #expect(try decoded(AgentChangeResult.self, future).state == .unknown)
}

/// A card's context is behind one link whose words are the code's, by what the card asks; the context's `life:` links come
/// with their kinds; a card with no context has no link. Read from the server's own inbox.
@Test func aCardsContextLinkIsWordedByWhatItAsks() throws {
    let all = try everyKindOfCheck()
    let draft = try #require(all.first { $0.draft != nil })
    #expect(draft.contextLinkTitle == "Why this reply?")
    #expect(draft.lifeLinks == [.init(ref: "msg:whatsapp|whatsapp:155@s.whatsapp.net/M1", kind: .message)])
    #expect(all.filter { ($0.context ?? "").isEmpty }.allSatisfy { $0.contextLinkTitle == nil })
    // A guessed person's link names whom it guesses (the inbox's guess carries no context since #2335).
    let guess = try JSONDecoder().decode(
        RequestForOwner.self,
        from: Data(
            #"{"ref":"dec_g","cardVersion":"0000000000000000","group":"guessed person","title":"t","question":"q","asker":"a","options":[],"clips":[],"likelyPeople":[{"kind":"person","name":"Kit","ref":"person:kit"}],"links":[],"context":"Seen in the chat."}"#
                .utf8))
    #expect(guess.contextLinkTitle == "Why Kit?")
    for request in all where request.contextLinkTitle != nil && request.draft == nil {
        switch request.group {
        case .ending: #expect(request.contextLinkTitle == "Why done?")
        case .newMatter, .yourMove: #expect(request.contextLinkTitle == "What Life saw")
        case .agentQuestion: #expect(request.contextLinkTitle == "Why it asks")
        default: #expect(request.contextLinkTitle?.hasSuffix("?") == true)
        }
    }
}

/// A `life:` link's page: a person's read by name and line, else Life's text less its data heading.
@Test func aLifeLinksReadIsAPersonOrLifesText() {
    #expect(
        LifeLinkRead(
            #"{"kind":"person","name":"Test Ana","line":"baker","ref":"person:test-ana"}"#, ref: "person:test-ana")
            == .person(name: "Test Ana", line: "baker"))
    #expect(
        LifeLinkRead(LifeLinkRead.heading + "\n\nEpisode of 3 Nov\nhello", ref: "ep_0123456789ab")
            == .text("Episode of 3 Nov\nhello"))
}

/// Every kind of check the server makes: his inbox, and the new matter's check again on its matter's page.
private func everyKindOfCheck() throws -> [RequestForOwner] {
    try decoded(
        Inbox.self,
        withOptionRoles(
            wireText("life/read_pending_owner_requests.json"),
            ["start": .start, "organization": .organization, "later": .later, "not-yet": .notYet])
    ).requestsForOwner
        + decoded(Matter.self, withOptionRoles(wireText("life/read_matter_found.json"), ["start": .start]))
        .requestsForOwner
        + decoded(Matter.self, wireText("life/read_matter.json")).requestsForOwner.filter { $0.group == .ending }
}

/// Every kind Life sends answers with its own options, as `answer_request_for_owner` takes them: one tap for an option that takes
/// nothing more, the person or the name for one that names someone, his words for one that takes a note, and his own
/// words only where an agent reads them (a request). Read from the server's own inbox, never a hand-made one.
@Test func everyKindOfCardAnswersAsLifeTakesIt() throws {
    let all = try everyKindOfCheck()
    func card(_ group: RequestForOwnerGroup) throws -> RequestForOwner { try #require(all.first { $0.group == group }) }
    // no `fix` card in the fixtures yet
    #expect(Set(all.map(\.group)) == Set(RequestForOwnerGroup.allCases).subtracting([.unknown, .fix]))

    let request = try card(.agentQuestion)
    #expect(
        request.answer(request.options[0])
            == AnswerRequest(ref: request.ref, options: ["yes"], cardVersion: request.cardVersion))
    #expect(
        request.answer(words: "Later")
            == AnswerRequest(ref: request.ref, options: [], note: "Later", cardVersion: request.cardVersion))
    #expect(request.takesOwnWords && request.namingOption == nil)

    let ending = try card(.ending)
    #expect(ending.options.compactMap(ending.answer).map(\.options) == [["outdated"], ["false"]])
    #expect(ending.answer(words: "x") == nil && !ending.takesOwnWords)

    let same = try card(.samePerson)
    #expect(same.options.compactMap(same.answer).map(\.options) == [["same-person"], ["not-this-person"]])
    #expect(same.options.compactMap(same.answer).allSatisfy { $0.ref == same.ref })

    let found = try card(.newMatter)
    #expect(found.options.map(\.id) == ["start", "dismiss"])
    #expect(
        found.answer(found.options[0])
            == AnswerRequest(ref: found.ref, options: ["start"], note: found.goal, cardVersion: found.cardVersion))
    #expect(found.answer(words: "Framed") == nil && !found.takesOwnWords)

    // Mark step done ends his step; Hand over hands over the goal shown, as Start does.
    let move = try card(.yourMove)
    #expect(move.options.map(\.id) == ["done", "start", "not-yet", "drop"] && move.filled?.id == "done")
    #expect(move.isEnding(try #require(move.answer(move.options[0]))))
    #expect(
        move.answer(move.options[1])
            == AnswerRequest(ref: move.ref, options: ["start"], note: move.goal, cardVersion: move.cardVersion))
    #expect(move.isHandOver(move.options[1]) && !move.isHandOver(move.options[2]))
    #expect(
        move.answer(move.options[2])
            == AnswerRequest(ref: move.ref, options: ["not-yet"], cardVersion: move.cardVersion)
            && !move.takesOwnWords)
    #expect(
        move.answer(move.options[3])
            == AnswerRequest(ref: move.ref, options: ["drop"], cardVersion: move.cardVersion))
    // A hand-over hands the goal only the card shows: never a notification's button.
    for request in [move, found] {
        #expect(!OwnerRequestNotification.actions(request).map(\.identifier).contains("option:start"))
    }

    for group in [RequestForOwnerGroup.name, .contactsCard] {
        let request = try card(group)
        let only = try #require(request.namingOption)
        #expect(request.answer(only) == nil, "\(group): its one option needs who it is")
        #expect(
            request.answer(naming: .person("person:gran"))
                == AnswerRequest(
                    ref: request.ref, options: [only.id], person: "person:gran", cardVersion: request.cardVersion))
        // A name he types is a new person's name (the create sheet's): the one person Life holds by it, else added (life#721).
        #expect(
            request.answer(naming: .name("Gran"))
                == AnswerRequest(
                    ref: request.ref, options: [only.id], name: "Gran", cardVersion: request.cardVersion)
        )
        #expect(!request.takesOwnWords)
    }
    // The create sheet: the person through the naming option, his words only when given; the organization by its own.
    let name = try card(.name)
    #expect(!name.createsByName, "Life has people to suggest")
    #expect(
        name.answer(creating: "Sam Vale", note: nil, asOrganization: false)
            == AnswerRequest(ref: name.ref, options: ["this-is"], name: "Sam Vale", cardVersion: name.cardVersion))
    #expect(
        name.answer(creating: "Sam Vale", note: "A shop", asOrganization: true)
            == AnswerRequest(
                ref: name.ref, options: ["organization"], note: "A shop", name: "Sam Vale",
                cardVersion: name.cardVersion))
    #expect(request.answer(creating: "Lou", note: nil, asOrganization: false) == nil)
    #expect(try card(.voice).organizationOption == nil)
    #expect(try card(.contactsCard).likelyPeople.map(\.ref) == ["person:gran", "person:partner"])
    #expect(try card(.contactsCard).networkIdentity == nil)
    #expect(try card(.contactsCard).contactsCard?.name == "Lou")
    #expect(try card(.contactsCard).contactsCard?.handles == ["+33600000009"])

    let guess = try card(.guessedPerson)
    #expect(
        guess.answer(guess.options[0])
            == AnswerRequest(ref: guess.ref, options: ["this-is"], cardVersion: guess.cardVersion))
    #expect(guess.namingOption?.id == "same-person")

    let voice = try card(.voice)
    #expect(voice.namingOption?.id == "this-is")
    #expect(voice.isNamingFilled && !guess.isNamingFilled && !found.isNamingFilled)
    #expect(voice.answer(voice.options[0]) == nil)
    #expect(
        voice.answer(naming: .person("person:gran"))
            == AnswerRequest(
                ref: voice.ref, options: ["this-is"], person: "person:gran", cardVersion: voice.cardVersion))
    #expect(
        voice.answer(naming: .name("Sam"))
            == AnswerRequest(ref: voice.ref, options: ["this-is"], name: "Sam", cardVersion: voice.cardVersion))
    // "A stranger", "TV or video" and "Don't ask again" answer on their own.
    #expect(voice.options.dropFirst().compactMap(voice.answer).count == 3)

    // No button reads like the words a model is given.
    #expect(all.flatMap(\.options).allSatisfy { !$0.label.contains("`") && $0.label.count < 30 })
}

/// Only a name card opens the create sheet: a voice's new name goes to the voice server alone, and a Contacts card's `about` holds
/// its handles, never a name to create. Its note is his words only: trimmed, and never Life's guess (life#737).
@Test func onlyANameCardCreatesBySheet() throws {
    let all = try everyKindOfCheck()
    func card(_ group: RequestForOwnerGroup) throws -> RequestForOwner { try #require(all.first { $0.group == group }) }
    let name = try card(.name)
    #expect(name.createsBySheet && name.askedName != nil)
    let organization = try #require(name.organizationOption)
    #expect(name.createsOrganizationBySheet(organization), "\"Organization\" opens the sheet, never answers at once")
    #expect(name.options.filter(name.createsOrganizationBySheet).map(\.id) == ["organization"])
    for group in [RequestForOwnerGroup.voice, .contactsCard] {
        let request = try card(group)
        #expect(!request.createsBySheet && !request.createsByName && request.askedName == nil, "\(group)")
        #expect(request.answer(creating: "Lou", note: "Gran's friend", asOrganization: false) == nil, "\(group)")
    }
    let guess = "Mentioned by Nora Keller, about “Quote”"
    let create = { (note: String) in
        name.answer(creating: " Sam Vale ", note: note, guess: guess, asOrganization: false)
    }
    #expect(create(guess + " ")?.note == nil, "a whitespace edit of Life's guess is not his words")
    #expect(
        create(guess.replacing(" by ", with: "  by "))?.note == nil, "nor is a space doubled between its words")
    #expect(create("  ")?.note == nil)
    #expect(create(" Nora's architect ")?.note == "Nora's architect")
    #expect(create("x")?.name == "Sam Vale")
}

@Test func theAskerIsNamedOnce() throws {
    let all = try everyKindOfCheck()
    let voice = try #require(all.first { $0.group == .voice })
    #expect(voice.agentName(runtime: nil) == nil)
    #expect(all[0].agentName(runtime: "Studio") == "Studio")
    #expect(all[0].agentName(runtime: nil) == "Orbit")
    let name = try #require(all.first { $0.group == .name })
    #expect(name.agentName(runtime: nil) == nil)
}

/// An ask names the agent that asked it, so its program shows even once that agent is over; an ask naming none shows
/// no program, never the program of another agent on its matter.
@Test func theAskingAgentsProgramIsTheOneItNames() throws {
    func edited(_ path: String, _ change: (inout [String: Any]) -> Void) throws -> Data {
        var json = try #require(JSONSerialization.jsonObject(with: Data(wireText(path).utf8)) as? [String: Any])
        change(&json)
        return try JSONSerialization.data(withJSONObject: json)
    }
    let decoder = JSONDecoder.wire
    let agents = try decoder.decode(
        RegisteredAgents.self,
        from: edited("life/read_registered_agents.json") { json in
            var list = json["agents"] as? [[String: Any]] ?? []
            list[0]["id"] = "agt_over"
            list[0]["runtime"] = "codex"
            list[0]["status"] = "ended"
            json["agents"] = list
        }
    ).agents
    let inbox = try decoder.decode(
        Inbox.self,
        from: edited("life/read_pending_owner_requests.json") { json in
            var ownerRequests = json["requestsForOwner"] as? [[String: Any]] ?? []
            let at = ownerRequests.firstIndex { $0["group"] as? String == "agent question" } ?? 0
            ownerRequests[at]["agent"] = "agt_over"
            json["requestsForOwner"] = ownerRequests
        })
    let request = try #require(inbox.requestsForOwner.first { $0.group == .agentQuestion })
    #expect(request.askingRuntime(among: agents) == "codex")
    #expect(request.askingRuntime(among: []) == nil)
    let unnamed = try #require(
        decoded(
            Inbox.self,
            withOptionRoles(
                wireText("life/read_pending_owner_requests.json"),
                ["start": .start, "organization": .organization, "later": .later, "not-yet": .notYet])
        ).requestsForOwner.first { $0.group == .agentQuestion })
    #expect(unnamed.agent == nil && unnamed.askingRuntime(among: agents) == nil)
    // Its "Open in" opens the session the server names (`session`), not a link it was asked with.
    #expect(unnamed.session == "https://agents.example.test/s/1")
    let lifes = try #require(inbox.requestsForOwner.first { $0.agentName(runtime: nil) == nil })
    #expect(lifes.askingRuntime(among: agents) == nil)
}

/// A whole inbox made from the server's own read: one ask per ref (its push `push-<ref>`), in the part of his opening screen given.
private func asks(
    _ parts: [(String, OpeningPart)], groups: [String: String] = [:]
) throws -> Inbox {
    let wire = try #require(
        JSONSerialization.jsonObject(
            with: Data(
                withOptionRoles(
                    wireText("life/read_pending_owner_requests.json"),
                    ["start": .start, "organization": .organization, "later": .later, "not-yet": .notYet]
                ).utf8)) as? [String: Any])
    let first = try #require((wire["requestsForOwner"] as? [[String: Any]])?.first)
    let ownerRequests = parts.map { ref, part in
        first.merging([
            "ref": ref, "pushId": "push-\(ref)", "openingPart": part.rawValue,
            "group": groups[ref] ?? first["group"] ?? "",
        ]) { $1 }
    }
    let body = wire.merging(["requestsForOwner": ownerRequests, "total": ownerRequests.count]) { $1 }
    return try decoded(Inbox.self, String(decoding: JSONSerialization.data(withJSONObject: body), as: UTF8.self))
}

@Test func theFilledOptionIsTheFirst() throws {
    #expect(
        try asks([("b1", .now)]).requestsForOwner[0].filled?.id
            == #require(asks([("b1", .now)]).requestsForOwner[0].options.first).id
    )
}

/// A name card with no one to suggest offers "Create <name>", the longest name it asks about.
@Test func aNameWithNoOneToSuggestIsCreatedByItsWholeName() throws {
    let inbox =
        try JSONSerialization.jsonObject(
            with: Data(
                withOptionRoles(
                    wireText("life/read_pending_owner_requests.json"),
                    ["start": .start, "organization": .organization, "later": .later, "not-yet": .notYet]
                ).utf8)) as? [String: Any]
    let requests: [[String: Any]] = try #require(inbox?["requestsForOwner"] as? [[String: Any]])
    var name = try #require(requests.first { $0["group"] as? String == "name" })
    (name["likelyPeople"], name["about"]) = ([], ["Sam", "Sam Vale"])
    let request = try decoded(
        RequestForOwner.self, String(decoding: JSONSerialization.data(withJSONObject: name), as: UTF8.self))
    #expect(request.createsByName)
    #expect(request.askedName == "Sam Vale")
}

/// A matter's icon, down the chain: his pick, Life's, the first area's icon, the folder. Only a key this app knows is
/// drawn, chosen in the grid and attributed; his own pick is what Undo puts back, known or not.

/// Undo's earlier pick after a write whose read failed: Life's `key` on the row, he picks `sign`, the write goes and
/// the matter read fails, so the row still says `key`; his next pick's Undo must put back `sign`, never Life's pick.
/// A read loaded after the write is the row's word again.

/// His answer is confirmed while a read asked before it is still on its way: that read, landing after, still lists the
/// card, and the card stays out. A read asked after the answer wins, even one that lists it (Life kept it open).

/// After a restart, a matter read kept from before an answer can still be opened offline: the answer is kept until
/// every kept read was asked after it, and only then forgotten (at launch, when no read is under way).

/// The answers a phone kept before an upgrade still leave their cards out after it: the kept shape is only the times.

/// A tapped push shows its card from the first frame: the cached inbox's, else the notification's, first in what is in
/// hand. Only a read asked after the tap says whether it is still open.

/// A pushed card past the read's limit, answered: the read after the answer, cut off before it, never puts it back.
/// Held for Undo it is out too, and back once undone; an answer that keeps the card open is never confirmed, so stays.

/// A notification's card counts only for its own push, read from the Life the phone is paired with now.
@Test func aKeptCardCountsOnlyUnderThePairingItWasReadFrom() throws {
    let request = try asks([("n1", .now)]).requestsForOwner[0]
    let wire = try #require(
        JSONSerialization.jsonObject(
            with: Data(
                withOptionRoles(
                    wireText("life/read_pending_owner_requests.json"),
                    ["start": .start, "organization": .organization, "later": .later, "not-yet": .notYet]
                ).utf8)) as? [String: Any])
    let first = try #require((wire["requestsForOwner"] as? [[String: Any]])?.first)
    let kept = String(
        decoding: try JSONSerialization.data(withJSONObject: first.merging(["ref": "n1", "pushId": "push-n1"]) { $1 }),
        as: UTF8.self)
    let a = URL(string: "https://life-a.example.test")!
    let b = URL(string: "https://life-b.example.test")!
    let pairedA = PairingTarget(origin: a)
    let pairedB = PairingTarget(origin: b)
    // Delivered under A, opened under A: the card.
    #expect(
        OwnerRequestNotification.decodeRequestForOwner(
            kept, pushId: "push-n1", life: a.absoluteString, pairedWith: pairedA)?.ref
            == request.ref)
    // Delivered under A, opened under B: nothing; the read under B opens it.
    #expect(
        OwnerRequestNotification.decodeRequestForOwner(
            kept, pushId: "push-n1", life: a.absoluteString, pairedWith: pairedB) == nil)
    // An older notification that names no Life, or another push's card: nothing.
    #expect(
        OwnerRequestNotification.decodeRequestForOwner(kept, pushId: "push-n1", life: nil, pairedWith: pairedA) == nil)
    #expect(
        OwnerRequestNotification.decodeRequestForOwner(
            kept, pushId: "push-x", life: a.absoluteString, pairedWith: pairedA) == nil)
}

/// Every answer from a notification goes through one door (`OwnerRequestNotification.card`): a card kept under A, answered from
/// its button after the phone paired with B, is B's only if B's own read of its pushId holds it, and B's pushIds are not
/// A's; a notification older than the binding is read by its pushId, past any whole read's limit.
@Test func aNotificationsCardIsOnlyTheOneTheLifePairedNowHolds() async throws {
    let wire = try #require(
        JSONSerialization.jsonObject(
            with: Data(
                withOptionRoles(
                    wireText("life/read_pending_owner_requests.json"),
                    ["start": .start, "organization": .organization, "later": .later, "not-yet": .notYet]
                ).utf8)) as? [String: Any])
    let first = try #require((wire["requestsForOwner"] as? [[String: Any]])?.first)
    let card = first.merging(["ref": "name:alex", "pushId": "push-a"]) { $1 }
    let kept = String(decoding: try JSONSerialization.data(withJSONObject: card), as: UTF8.self)
    func inbox(_ ownerRequests: [[String: Any]], total: Int) throws -> String {
        let body = wire.merging(["requestsForOwner": ownerRequests, "total": total]) { $1 }
        return String(decoding: try JSONSerialization.data(withJSONObject: body), as: UTF8.self)
    }
    let a = URL(string: "https://life-a.example.test")!
    let b = URL(string: "https://life-b.example.test")!
    let pairedA = PairingTarget(origin: a)
    let pairedB = PairingTarget(origin: b)
    // Kept under A, its button tapped under B: B's read holds its own card of that ref, under B's pushId, never A's.
    let bHolds = try inbox([first.merging(["ref": "name:alex", "pushId": "push-b"]) { $1 }], total: 1)
    let crossed = await OwnerRequestNotification.card(
        pushId: "push-a", kept: kept, life: a.absoluteString, pairedWith: pairedB
    ) { _ in bHolds }
    #expect(crossed == nil)
    // Kept under A, answered under A: the kept card, with no read.
    let bound = await OwnerRequestNotification.card(
        pushId: "push-a", kept: kept, life: a.absoluteString, pairedWith: pairedA
    ) {
        _ in
        Issue.record("a bound card needs no read")
        return ""
    }
    #expect(bound?.ref == "name:alex")
    // A notification from before the binding, its card the 600th open: Life's read of its pushId holds it.
    let legacyRead = try inbox([card], total: 600)
    let legacy = await OwnerRequestNotification.card(pushId: "push-a", kept: kept, life: nil, pairedWith: pairedA) {
        _ in
        legacyRead
    }
    #expect(legacy?.ref == "name:alex")
    // Not paired: nothing, and nothing read.
    let unpaired = await OwnerRequestNotification.card(pushId: "push-a", kept: kept, life: nil, pairedWith: nil) { _ in
        Issue.record("no read without a pairing")
        return ""
    }
    #expect(unpaired == nil)
}

/// Asked `ifNot` its version, Life's "nothing changed" keeps the read held; any other answer is a new read, and an
/// inbox changed on the phone is no longer Life's version.

/// "Someone else…" on a voice offers everyone he knows, not only the card's guesses again (his report, 22 Nov): the
/// guesses first, then the People list, never him, no organization; a name with a slash is answered as typed.
@Test func someoneElseOffersEveryoneHeKnows() throws {
    let voice = try JSONDecoder().decode(
        RequestForOwner.self,
        from: Data(
            #"{"ref":"voice:v1","cardVersion":"0000000000000000","group":"voice","title":"t","question":"Who is this?","asker":"Life","options":[{"id":"is-them","label":"Yes"},{"id":"this-is","label":"Someone else…","takes":"person or name"}],"clips":[],"likelyPeople":[{"ref":"person:test-ana","name":"Test Ana","kind":"person"}],"links":[]}"#
                .utf8))
    let everyone = try JSONDecoder().decode(
        [Party].self,
        from: Data(
            #"[{"ref":"person:me","name":"Me","kind":"person"},{"ref":"person:test-ana","name":"Test Ana","kind":"person"},{"ref":"person:test-bo","name":"Test Bo","kind":"person"},{"ref":"person:test-co","name":"Test Co","kind":"organization"}]"#
                .utf8))
    #expect(voice.peopleToPick(among: everyone).map(\.ref) == ["person:test-ana", "person:test-bo"])
    #expect(
        voice.answer(naming: .name("Zed/Zeda"))
            == AnswerRequest(
                ref: "voice:v1", options: ["this-is"], name: "Zed/Zeda", cardVersion: voice.cardVersion))
}

/// A queued answer outlives a restart: every kind comes back from disk as it was asked.
@Test func everyQueuedAnswerKindSurvivesARestart() throws {
    let asked: [AnswerRequest] = [
        .rating("a", .good), .later("b"), .undoing("c"),
        .editing("d", bubbles: [.init(i: 0, text: "Hi Kit")], cardVersion: "0123456789abcdef"),
        AnswerRequest(
            ref: "e", options: ["yes"], note: "go", person: "person:p1", name: "Kit",
            cardVersion: "fedcba9876543210"),
    ]
    let back = try asked.map { try JSONDecoder().decode(AnswerRequest.self, from: JSONEncoder().encode($0)) }
    #expect(back == asked)
}

@Test func answerStaleRevisionCardVersionWireContract() throws {
    let move = try decoded(
        RequestForOwner.self,
        #"{"ref":"move:m1/s1","cardVersion":"abcdef0123456789","group":"your move","title":"Pay","question":"Done?","asker":"Life","options":[{"id":"done","label":"Mark step done","ends":"step"},{"id":"not-yet","label":"Not yet","role":"not-yet","askAgainAt":"2026-11-19T14:00:00.000Z"},{"id":"wait","label":"Wait","role":"put-off"}],"clips":[],"likelyPeople":[],"links":[]}"#
    )
    #expect(move.answer(move.options[0])?.cardVersion == "abcdef0123456789")
    #expect(move.answer(move.options[1])?.cardVersion == "abcdef0123456789")
    #expect(move.answer(move.options[1])?.until == nil)
    #expect(move.answer(move.options[2])?.cardVersion == nil)
    #expect(AnswerRequest.later(move.ref).cardVersion == nil)
    #expect(AnswerRequest.revising(move.ref, "shorter").cardVersion == nil)
}

/// A matter's v2 fields decode, and who moves next reads them: closed, his hold, its watch, else Life.
@Test func matterDecodesItsV2FieldsAndWhoMovesNext() throws {
    let json = #"""
        {
          "id": "matter_1",
          "name": "Watch repair",
          "status": "waiting_on_someone",
          "steps": [],
          "agents": [{"id":"agt_1","title":"Watch","status":"waiting","runtime":"claude","notes":"","wakesOn":[],"amber":[]}],
          "requestsForOwner": [],
          "lifecycle": "open",
          "control": "life",
          "watch": {"expects": "Reply with quote", "who": "the shop", "until": "2026-12-05T09:00:00Z"},
          "work": {"agent": "agt_1", "lease": "parked", "lastResult": "Asked for a quote"},
          "sources": [{"at": "2026-12-03T09:30:00Z", "channel": "whatsapp", "quote": "We will send a quote Friday", "ref": "msg:wa|1"}],
          "unknowns": ["Whether glass needs replacing"],
          "told": [{"at": "2026-12-03T11:00:00Z", "kind": "redraft", "words": "Keep it short"}]
        }
        """#
    let waiting = try decoded(Matter.self, json)
    #expect(waiting.watch?.expects == "Reply with quote")
    #expect(waiting.watch?.until != nil)
    #expect(waiting.worker?.id == "agt_1" && waiting.work.lease == .parked)
    #expect(waiting.whoMovesNext == .waitingOnSomeone("the shop"))
    #expect(waiting.canChangeResponsibility)
    let checking = try decoded(
        Matter.self, json.replacingOccurrences(of: #""lifecycle": "open""#, with: #""lifecycle": "closing""#))
    #expect(checking.lifecycle == .closing && checking.canChangeResponsibility)

    let held = try decoded(
        Matter.self, json.replacingOccurrences(of: #""control": "life""#, with: #""control": "owner""#))
    #expect(held.whoMovesNext == .owner)
    #expect(held.whoMovesNext.label == "You’re handling it")

    let closedJson = json.replacingOccurrences(
        of: #""lifecycle": "open""#,
        with: #""lifecycle": "closed", "closed": {"at": "2026-12-04T10:00:00Z", "ending": "done", "proof": "model", "#
            + #""refs": [{"at": "2026-12-04T09:58:00Z", "ref": "msg:wa|2"}]}"#)
    let closed = try decoded(Matter.self, closedJson)
    #expect(closed.whoMovesNext == .closed && !closed.canChangeResponsibility)
    #expect(closed.closed?.proof == .model && closed.closed?.refs.map(\.ref) == ["msg:wa|2"])
}

/// Regression case: matter-closure-proof-parity
/// Known proofs decode directly; retired and future proofs map to `.unknown` without losing the record or owner attribution.
@Test internal func closedMatterProofDecodesKnownAndToleratesUnknowns() throws {
    let base: String = #"""
        {"id":"matter_1","name":"Watch repair","status":"done","steps":[],"agents":[],"requestsForOwner":[],
        "lifecycle":"closed","control":"life","work":{"lease":"idle"},"told":[],
        "closed":{"at":"2026-12-04T10:00:00Z","ending":"done","proof":"PROOF","refs":[{"at":"2026-12-04T09:58:00Z","ref":"msg:wa|2"}]}}
        """#
    let cases: [(String, Matter.Closed.Proof)] = [
        ("owner", .owner), ("code", .code), ("model", .model), ("legacy", .unknown), ("future_proof", .unknown),
    ]
    for (raw, expected) in cases {
        let matter: Matter = try decoded(Matter.self, base.replacingOccurrences(of: "PROOF", with: raw))
        #expect(matter.whoMovesNext == .closed && !matter.canChangeResponsibility)
        #expect(matter.closed?.ending == .done && matter.closed?.refs.map(\.ref) == ["msg:wa|2"])
        #expect(matter.closed?.proof == expected)
        #expect((matter.closed?.proof == .owner) == (raw == "owner"))
    }
}

/// Life's wire read of one matter carries the v2 fields.
@Test func theWireMatterReadsItsWatchAndWork() throws {
    let matter = try decoded(Matter.self, wireText("life/read_matter.json"))
    #expect(matter.lifecycle == .open && matter.control == .life)
    #expect(matter.watch?.expects == "The shop's quote")
    #expect(matter.work.agent == nil && matter.work.lease == .idle)
}

/// A draft's optional plain translation decodes cleanly alongside the exact sent text.
@Test func draftDecodesOptionalTranslation() throws {
    let json =
        #"{"ref":"dec_t1","cardVersion":"0000000000000000","group":"agent question","title":"Reply","question":"Send?","asker":"a","draft":{"to":"Sam","channel":"whatsapp","text":"สวัสดีครับ","translation":"Hello"},"options":[{"id":"send","label":"Send","outgoing":true}],"clips":[],"likelyPeople":[],"links":[]}"#
    let request = try decoded(RequestForOwner.self, json)
    #expect(request.draft?.text == "สวัสดีครับ")
    #expect(request.draft?.translation == "Hello")
}

@Test func aDroppedButtonSaysDroppedOnceDone() throws {
    let options = try decoded(
        [RequestForOwner.Option].self,
        #"[{"id":"a","label":"Drop","icon":"drop"},{"id":"b","label":"Mark step done","icon":"done"},"#
            + #"{"id":"c","label":"Send","outgoing":true,"icon":"send"}]"#)
    #expect(options.map(\.doneLabel) == ["Dropped", "Done", "Sent"])
}

/// His take of a matter already his writes nothing, and Life's answer says so: his edit field hands back only what it took.
@Test func matterHolderAnswerSaysWhetherLifeWroteIt() {
    #expect(MatterHolderAnswer.isWritten(#"{"done":[{"id":"mat_1","rev":2}]}"#))
    #expect(!MatterHolderAnswer.isWritten(#"{"done":[]}"#))
    #expect(!MatterHolderAnswer.isWritten("Not done: no matter mat_1."))
}

/// A multi-select card reads as one, its plain no marked; a card without the field is single-pick.
@Test func aMultiSelectCardReadsItsTicksAndItsPlainNo() throws {
    let card = try decoded(
        RequestForOwner.self,
        #"{"group":"agent question","ref":"d","cardVersion":"0000000000000000","title":"Plan the party","question":"Which venues?","asker":"a","multiSelect":true,"recommended":"park","options":[{"id":"park","label":"Park","takes":null},{"id":"drop","label":"Drop","takes":null,"icon":"drop","plainNo":true}],"clips":[],"likelyPeople":[],"links":[]}"#
    )
    #expect(card.isMultiSelect && card.options.map { $0.plainNo == true } == [false, true])
    // Its ticks need the app: only its plain no is a notification's one tap.
    #expect(card.options.map { OwnerRequestNotification.isOneTap($0, of: card) } == [false, true])
    let old = try decoded(
        RequestForOwner.self,
        #"{"group":"agent question","ref":"d","cardVersion":"0000000000000000","title":"T","question":"Q?","asker":"a","options":[{"id":"a","label":"A"}],"clips":[],"likelyPeople":[],"links":[]}"#
    )
    #expect(!old.isMultiSelect)
}

/// SHARED-RULES §2, §4, §11: effect lines come strictly from wire fields (`closes`, `role: discard` / `discards`,
/// `askAgainAt`) plus the invariant debt notice — never guessed from option labels.
@Test func wireDrivenEffectLinesAndOverflowClassification() throws {
    let now = try #require(Date(wire: "2026-12-18T10:00:00Z"))
    let askAgain = try #require(Date(wire: "2026-12-19T09:00:00Z"))
    let expectedWhen = askAgain.relativeDay(now: now, withTime: true)

    // S2b draft card: opaque labels still classify and show wire-backed effects; an unclosed Drop stays hidden when
    // "No reply needed" is present, and an option with only label text produces no effect.
    let draftCard = try decoded(
        RequestForOwner.self,
        """
        {
          "group": "agent question",
          "ref": "d_draft",
          "cardVersion": "0000000000000000",
          "title": "Reply to Jonas",
          "question": "Send?",
          "asker": "a",
          "askAgainAt": "2026-12-19T09:00:00Z",
          "draft": { "to": "Jonas", "text": "Hi" },
          "options": [
            { "id": "send", "label": "Send to Jonas", "outgoing": true, "role": "send" },
            { "id": "opaque-discard", "label": "Custom label", "role": "discard", "discards": true },
            { "id": "label-only", "label": "I’ll handle it" },
            { "id": "label-only-no-reply", "label": "No reply needed" },
            {
              "id": "no-reply-2",
              "label": "No reply needed",
              "role": "no-reply",
              "icon": "drop",
              "closes": {
                "action": "drop",
                "matter": { "id": "m_1", "name": "Dinner with Jonas" },
                "matterOutcome": "closes_matter",
                "remainingSteps": 0,
                "steps": [{ "kind": "promise", "ref": "obs_1", "text": "Reply" }],
                "todoItems": []
              }
            },
            { "id": "drop", "label": "Don’t send", "icon": "drop" },
            { "id": "no", "label": "Skip", "icon": "no", "plainNo": true }
          ],
          "clips": [],
          "likelyPeople": [],
          "links": []
        }
        """
    )
    #expect(
        draftCard.options.map { draftCard.isNoReplyNeeded($0) } == [false, false, false, false, true, false, false])
    #expect(draftCard.options.map { draftCard.isDrop($0) } == [false, false, false, false, false, true, false])
    #expect(
        draftCard.options.map { draftCard.isDraftPlainNo($0) } == [false, false, false, false, false, false, true])
    #expect(
        draftCard.options.map { draftCard.isOverflowMenuAction($0) } == [false, false, false, false, true, true, true])
    #expect(draftCard.options.map { draftCard.showsInMainRow($0) } == [true, true, true, true, false, false, false])
    // Deliberate: on a draft card with "No reply needed" (even with minted id `no-reply-2`), an asker's plain Drop /
    // plainNo is omitted beside it in •••.
    #expect(draftCard.overflowMenuOptions.map(\.id) == ["no-reply-2"])
    // `role: "no-reply"` classifies as "No reply needed" even without `closes` and with a minted id.
    let roleOnlyNoReply = try decoded(
        RequestForOwner.self,
        #"{"group":"agent question","ref":"d_role_no_reply","cardVersion":"0000000000000000","title":"Reply","question":"Send?","asker":"a","draft":{"to":"Jonas","text":"Hi"},"options":[{"id":"send","label":"Send","outgoing":true,"role":"send"},{"id":"no-reply-2","label":"No reply needed","role":"no-reply"},{"id":"no","label":"Don’t send","icon":"no","plainNo":true}],"clips":[],"likelyPeople":[],"links":[]}"#
    )
    #expect(roleOnlyNoReply.options.map { roleOnlyNoReply.isNoReplyNeeded($0) } == [false, true, false])
    #expect(roleOnlyNoReply.options.map { roleOnlyNoReply.showsInMainRow($0) } == [true, false, false])
    #expect(roleOnlyNoReply.overflowMenuOptions.map(\.id) == ["no-reply-2"])
    // An asker's closing "Drop it" (`icon: "drop"`, `ends: "step"`, `closes.action == .drop`) never masquerades as
    // Life's "No reply needed": with `no-reply-2` present, only `no-reply-2` appears in •••; without `no-reply-2`,
    // "Drop it" stays destructive (`isDrop`) with its own drop effect (never "Nothing is sent.").
    let draftWithClosingDrop = try decoded(
        RequestForOwner.self,
        """
        {
          "group": "agent question",
          "ref": "d_drop_and_no_reply",
          "cardVersion": "0000000000000000",
          "title": "Reply to Jonas",
          "question": "Send?",
          "asker": "a",
          "draft": { "to": "Jonas", "text": "Hi" },
          "options": [
            { "id": "send", "label": "Send", "outgoing": true, "role": "send" },
            {
              "id": "drop-it",
              "label": "Drop it",
              "icon": "drop",
              "ends": "step",
              "closes": {
                "action": "drop",
                "matter": { "id": "m_1", "name": "Dinner with Jonas" },
                "matterOutcome": "keeps_matter_open",
                "remainingSteps": 1,
                "steps": [{ "kind": "promise", "ref": "obs_1", "text": "Reply" }],
                "todoItems": []
              }
            },
            { "id": "discard", "label": "I’ll handle it", "role": "discard", "discards": true },
            {
              "id": "no-reply-2",
              "label": "No reply needed",
              "role": "no-reply",
              "icon": "drop",
              "closes": {
                "action": "drop",
                "matter": { "id": "m_1", "name": "Dinner with Jonas" },
                "matterOutcome": "closes_matter",
                "remainingSteps": 0,
                "steps": [{ "kind": "promise", "ref": "obs_1", "text": "Reply" }],
                "todoItems": []
              }
            }
          ],
          "clips": [],
          "likelyPeople": [],
          "links": []
        }
        """
    )
    #expect(
        draftWithClosingDrop.options.map { draftWithClosingDrop.isNoReplyNeeded($0) } == [false, false, false, true])
    #expect(draftWithClosingDrop.options.map { draftWithClosingDrop.isDrop($0) } == [false, true, false, false])
    #expect(draftWithClosingDrop.overflowMenuOptions.map(\.id) == ["no-reply-2"])
    #expect(
        draftWithClosingDrop.effect(for: draftWithClosingDrop.options[1], now: now)
            == "Drops this step. 1 step left.")
    #expect(
        draftWithClosingDrop.effect(for: draftWithClosingDrop.options[3], now: now)
            == "Closes Dinner with Jonas. Nothing is sent.")
    let draftPlainNoOnly = try decoded(
        RequestForOwner.self,
        #"{"group":"agent question","ref":"d_plain_no","cardVersion":"0000000000000000","title":"Reply","question":"Send?","asker":"a","draft":{"to":"Jonas","text":"Hi"},"options":[{"id":"send","label":"Send","outgoing":true,"role":"send"},{"id":"no","label":"Don’t send","icon":"no","plainNo":true}],"clips":[],"likelyPeople":[],"links":[]}"#
    )
    #expect(draftPlainNoOnly.options.map { draftPlainNoOnly.showsInMainRow($0) } == [true, false])
    #expect(draftPlainNoOnly.overflowMenuOptions.map(\.id) == ["no"])
    // Non-draft multi-select plainNo stays in the main row (e.g. "None of these"), never moved to •••.
    let multiPlainNo = try decoded(
        RequestForOwner.self,
        #"{"group":"agent question","ref":"d_multi","cardVersion":"0000000000000000","title":"Venues","question":"Which?","asker":"a","multiSelect":true,"options":[{"id":"park","label":"Park"},{"id":"none","label":"None of these","icon":"no","plainNo":true}],"clips":[],"likelyPeople":[],"links":[]}"#
    )
    #expect(multiPlainNo.options.map { multiPlainNo.showsInMainRow($0) } == [true, true])
    #expect(multiPlainNo.overflowMenuOptions.isEmpty)
    let draftDropOnly = try decoded(
        RequestForOwner.self,
        #"{"group":"agent question","ref":"d_drop_only","cardVersion":"0000000000000000","title":"Reply","question":"Send?","asker":"a","draft":{"to":"Jonas","text":"Hi"},"options":[{"id":"send","label":"Send","outgoing":true,"role":"send"},{"id":"drop","label":"Don’t send","icon":"drop"}],"clips":[],"likelyPeople":[],"links":[]}"#
    )
    #expect(draftDropOnly.overflowMenuOptions.map(\.id) == ["drop"])
    #expect(
        draftCard.options.map { draftCard.effect(for: $0, now: now) } == [
            nil,
            nil,
            nil,
            nil,
            "Closes Dinner with Jonas. Nothing is sent.",
            nil,
            nil,
        ])
    #expect(draftCard.laterEffect(now: now) == LaterWords.backLine(askAgain, now: now))

    // Your-move card: Done shows its wire closure (matter + to-dos), Not yet shows askAgainAt (never "snoozed"),
    // and Drop shows its wire closure (plus the debt notice on a payment/debt card).
    let moveCard = try decoded(
        RequestForOwner.self,
        """
        {
          "group": "your move",
          "ref": "move:m_car/s_1",
          "cardVersion": "0000000000000000",
          "title": "Pay the garage",
          "question": "Did you pay the garage?",
          "asker": "Life",
          "needs": [{ "kind": "amount", "line": "€420", "value": 420, "currency": "EUR" }],
          "options": [
            {
              "id": "done",
              "label": "Done",
              "ends": "step",
              "closes": {
                "action": "done",
                "matter": { "id": "m_car", "name": "the car repair" },
                "matterOutcome": "closes_matter",
                "remainingSteps": 0,
                "steps": [{ "kind": "promise", "ref": "s_1", "text": "Pay" }],
                "todoItems": [
                  { "ref": "t_1", "text": "Pay" },
                  { "ref": "t_2", "text": "File receipt" }
                ]
              }
            },
            { "id": "not-yet", "label": "Not yet", "role": "not-yet", "askAgainAt": "2026-12-19T09:00:00Z" },
            {
              "id": "drop",
              "label": "Drop",
              "icon": "drop",
              "ends": "step",
              "closes": {
                "action": "drop",
                "matter": { "id": "m_car", "name": "the car repair" },
                "matterOutcome": "keeps_matter_open",
                "remainingSteps": 1,
                "steps": [{ "kind": "promise", "ref": "s_1", "text": "Pay" }],
                "todoItems": []
              }
            }
          ],
          "clips": [],
          "likelyPeople": [],
          "links": []
        }
        """
    )
    #expect(
        moveCard.options.map { moveCard.effect(for: $0, now: now) } == [
            "Closes the car repair and its 2 to-dos.",
            "Life asks again \(expectedWhen)",
            "Drops this step. 1 step left. The debt stays owed.",
        ])
    // Backed `not-yet` shows in the main row when `askAgainAt` is present.
    #expect(moveCard.options.map { moveCard.showsInMainRow($0) } == [true, true, false])

    // Debt Drop without wire `closes` keeps only "The debt stays owed."; non-debt Drop without `closes` stays hidden.
    let unclosedDebt = try decoded(
        RequestForOwner.self,
        #"{"group":"ending","ref":"d_debt","cardVersion":"0000000000000000","title":"Did you pay?","question":"Did you pay?","asker":"a","needs":[{"kind":"amount","line":"€420","value":420,"currency":"EUR"}],"options":[{"id":"done","label":"Done"},{"id":"drop","label":"Drop","icon":"drop"}],"clips":[],"likelyPeople":[],"links":[]}"#
    )
    #expect(unclosedDebt.options.map { unclosedDebt.effect(for: $0, now: now) } == [nil, "The debt stays owed."])
    #expect(unclosedDebt.laterEffect(now: now) == nil)

    // Without `askAgainAt`, both `role: "not-yet"` and Later stay hidden (SHARED-RULES §11).
    let unclosedPlain = try decoded(
        RequestForOwner.self,
        #"{"group":"ending","ref":"d_plain","cardVersion":"0000000000000000","title":"Still on?","question":"Still on?","asker":"a","options":[{"id":"done","label":"Done"},{"id":"not-yet","label":"Not yet","role":"not-yet"},{"id":"drop","label":"Drop","icon":"drop"}],"clips":[],"likelyPeople":[],"links":[]}"#
    )
    #expect(unclosedPlain.options.map { unclosedPlain.effect(for: $0, now: now) } == [nil, nil, nil])
    #expect(unclosedPlain.options.map { unclosedPlain.showsInMainRow($0) } == [true, false, false])
    #expect(unclosedPlain.laterEffect(now: now) == nil)
}
