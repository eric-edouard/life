import Foundation
import Testing
import Wire
@testable import LifeWire

struct MatterBriefingTests {
    private let english = Locale(identifier: "en_GB")

    private func decodeMatter(agents: String = "[]", _ extra: String = "") throws -> Matter {
        let json = """
            {
              "id": "matter_piano",
              "name": "Move Rowan’s piano to the new flat",
              "status": "moving",
              "steps": [],
              "agents": \(agents),
              "requestsForOwner": []
              \(extra)
            }
            """
        return try JSONDecoder.wire.decode(Matter.self, from: Data(json.utf8))
    }

    @Test func decodesWithBriefingPartsAndDates() throws {
        let matter = try decodeMatter(
            #"""
            ,
            "matterBriefing": {
              "headline": "One call and one yes, before the lift closes on 30 December.",
              "parts": [
                {"title": "Lift booking", "text": "The building holds it for you until that evening.", "date": "2026-12-30"},
                {"title": "Tuning", "text": "Avery has not said which week suits.", "date": null}
              ]
            }
            """#
        )
        let briefing = try #require(matter.matterBriefing)
        #expect(briefing.headline == "One call and one yes, before the lift closes on 30 December.")
        #expect(matter.showsQuietName)
        #expect(matter.pageHeadline == "One call and one yes, before the lift closes on 30 December.")
        #expect(briefing.parts.count == 2)
        #expect(briefing.parts[0].date?.number(locale: english) == "30")
        #expect(briefing.parts[0].date?.month(locale: english) == "Dec")
        #expect(
            briefing.parts[0].spoken(locale: english)
                == "Wednesday 30 December. Lift booking. The building holds it for you until that evening.")
        #expect(briefing.parts[1].date == nil)
        #expect(briefing.parts[1].spoken(locale: english) == "Tuning. Avery has not said which week suits.")
    }

    @Test(arguments: [
        "",
        #","matterBriefing":null"#,
        #","matterBriefing":{"headline":42}"#,
        #","matterBriefing":"not-an-object""#,
        #","matterBriefing":{"headline":"Hi","parts":[{"title":"Lift","text":"Soon","date":"next-week"}]}"#,
    ])
    func withoutBriefingOrMalformedStillDecodesMatter(extra: String) throws {
        let matter = try decodeMatter(extra)
        #expect(matter.matterBriefing == nil)
        #expect(!matter.showsQuietName)
        #expect(matter.pageHeadline == "Move Rowan’s piano to the new flat")
        #expect(matter.briefingParts.isEmpty)
    }

    @Test func branchNameAndAgentLabelNeverReachPageWordsWithOrWithoutBriefing() throws {
        let branch = "feat/piano-lift-automation"
        let label = "Move Rowan’s piano +2 · since 10 Dec"
        let agentsJSON = #"""
            [{
              "id": "agt_worker_99",
              "title": "\#(label)",
              "status": "running",
              "runtime": "pi",
              "branch": "\#(branch)",
              "notes": "ran tool read_matter on dec_99887766",
              "wakesOn": [],
              "amber": []
            }]
            """#
        let extraJSON = #"""
            ,
            "work": {"agent": "agt_worker_99", "lease": "running", "lastResult": "checked dec_99887766"},
            "situation": [{"cites": ["obs_1"], "markdown": "Internal notes mentioning \#(branch) and \#(label)"}]
            """#

        let withoutBriefing = try decodeMatter(agents: agentsJSON, extraJSON)
        let withBriefing = try decodeMatter(
            agents: agentsJSON,
            extraJSON
                + #"""
                ,
                "matterBriefing": {
                  "headline": "The fitter comes on 31 December, unless it rains.",
                  "parts": [{"title": "Fabric sample", "text": "Avery has not chosen the colour.", "date": null}]
                }
                """#
        )

        for matter in [withoutBriefing, withBriefing] {
            #expect(!matter.pageWords().joined(separator: "\n").contains(label))
            let shown = (matter.pageWords() + [matter.workerDisplayName, matter.workerStatusLine].compactMap(\.self))
                .joined(separator: "\n")
            #expect(!shown.contains(branch))
            #expect(!shown.contains("agt_worker_99"))
            #expect(!shown.contains("dec_99887766"))
            #expect(matter.workerDisplayName == label)
        }
    }

    @Test func quietLineMatchesEveryState() throws {
        let plain = try decodeMatter()
        #expect(plain.quietLine() == nil)
        #expect(plain.quietLine(isHiddenInLife: true)?.text == "Hidden in Life")
        #expect(plain.quietLine(isSaving: true)?.text == "Saving…")
        let failed = try #require(plain.quietLine(failureReason: "Could not reach Life"))
        #expect(failed.text == "Could not reach Life" && failed.isFailure)

        let ownerHeld = try decodeMatter(#","control":"owner""#)
        #expect(ownerHeld.quietLine()?.text == "You’re handling this")

        let closing = try decodeMatter(#","lifecycle":"closing""#)
        #expect(closing.quietLine()?.text == "Life thinks this is done")

        let done = try decodeMatter(
            #","lifecycle":"closed","closed":{"at":"2026-12-24T10:00:00Z","ending":"done","proof":"owner","refs":[]}"#
        )
        #expect(done.quietLine(locale: english, timeZone: .gmt)?.text == "Done · 24 December")

        let dropped = try decodeMatter(
            #","lifecycle":"closed","closed":{"at":"2026-12-24T10:00:00Z","ending":"dropped","proof":"owner","refs":[]}"#
        )
        #expect(dropped.quietLine(locale: english, timeZone: .gmt)?.text == "Dropped · 24 December")
    }

    @Test func matterLinkExistsForDraftSettledAndQueuedRequests() throws {
        let expected = RequestThreadItem.MatterLink(
            id: "matter_piano", name: "Move Rowan’s piano to the new flat")
        func requestJSON(ref: String, title: String, draft: String = "") -> String {
            #"""
            {
              "ref": "\#(ref)",
              "cardVersion": "v1",
              "isWaitingOnOwner": true,
              "group": "your move",
              "title": "\#(title)",
              "question": "\#(title)",
              "asker": "agent",
              "options": [{"id": "done", "label": "Done"}],
              "clips": [],
              "likelyPeople": [],
              "links": [],
              "needs": [],
              "matter": {"id": "matter_piano", "name": "Move Rowan’s piano to the new flat"}
              \#(draft)
            }
            """#
        }

        // Open draft request
        let draftItem = try JSONDecoder.wire.decode(
            RequestThreadItem.self,
            from: Data(
                #"""
                {
                  "ref": "dec_draft_1",
                  "state": "needs_you",
                  "requestForOwner": \#(requestJSON(
                      ref: "dec_draft_1",
                      title: "Send Avery the lift times",
                      draft: #","draft":{"to":"Avery","channel":"whatsapp","text":"Lift is booked 2-6pm."}"#
                  ))
                }
                """#.utf8))
        #expect(draftItem.matterLink() == expected)

        // Queued request (open card locally queued for send)
        let queuedItem = try JSONDecoder.wire.decode(
            RequestThreadItem.self,
            from: Data(
                #"""
                {
                  "ref": "dec_queued_1",
                  "state": "needs_you",
                  "requestForOwner": \#(requestJSON(ref: "dec_queued_1", title: "Call the movers before noon"))
                }
                """#.utf8))
        #expect(queuedItem.matterLink() == expected)

        // Settled request (closed on wire, carrying `asked`)
        let settledItem = try JSONDecoder.wire.decode(
            RequestThreadItem.self,
            from: Data(
                #"""
                {
                  "ref": "dec_settled_1",
                  "state": "settled",
                  "isOpen": false,
                  "requestForOwner": \#(requestJSON(ref: "dec_settled_1", title: "Call the movers before noon"))
                }
                """#.utf8))
        #expect(settledItem.requestForOwner == nil)
        #expect(settledItem.matterLink() == expected)
    }
}
