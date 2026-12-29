import Foundation
import LifeThreadState
import LifeWire
import Testing
import Wire

@Test func pluginCardUsesPluginRowAndNeverInlinesOrLeaksContext() throws {
    let pluginAskJSON = #"""
        {
          "kind": "ask",
          "ref": "req_plugin_1",
          "at": "2026-12-29T10:00:00Z",
          "state": "needs_you",
          "isOpen": true,
          "requestForOwner": {
            "ref": "req_plugin_1",
            "cardVersion": "v1",
            "group": "agent question",
            "title": "Approve Gemini Live",
            "question": "Add Gemini Live?",
            "asker": "owner",
            "context": "Plugin: Gemini Live (gemini-live)\nPermissions: network=[googleapis.com]",
            "options": [
              {"id": "allow", "label": "Add plugin"},
              {"id": "deny", "label": "Don’t add", "icon": "no"}
            ],
            "recommended": "allow",
            "clips": [],
            "likelyPeople": [],
            "links": [],
            "plugin": {
              "id": "gemini-live",
              "name": "Gemini Live",
              "description": "Talk with Life out loud.",
              "appearance": {"symbol": "wave", "accent": "#8AB4F8"},
              "asks": "add",
              "facts": [
                {"icon": "microphone", "title": "Hears you", "detail": "Only while you talk with it"}
              ]
            }
          }
        }
        """#

    let ordinaryAskJSON = #"""
        {
          "kind": "ask",
          "ref": "req_plain_1",
          "at": "2026-12-29T10:00:00Z",
          "state": "needs_you",
          "isOpen": true,
          "requestForOwner": {
            "ref": "req_plain_1",
            "cardVersion": "v1",
            "group": "agent question",
            "title": "Approve dinner",
            "question": "Book table for 8pm?",
            "asker": "owner",
            "context": "Nora asked for Thursday.",
            "options": [
              {"id": "allow", "label": "Book"},
              {"id": "deny", "label": "Skip", "icon": "no"}
            ],
            "recommended": "allow",
            "clips": [],
            "likelyPeople": [],
            "links": []
          }
        }
        """#

    let pluginItem = try JSONDecoder.wire.decode(RequestThreadItem.self, from: Data(pluginAskJSON.utf8))
    let ordinaryItem = try JSONDecoder.wire.decode(RequestThreadItem.self, from: Data(ordinaryAskJSON.utf8))

    #expect(ThreadRequestPresentation.isPluginCard(pluginItem))
    #expect(!ThreadRequestPresentation.isPluginCard(ordinaryItem))

    // Plugin card always stays a row with verb "Review" and no raw context; ordinary card inlines.
    let pluginPres = ThreadRequestPresentation.evaluate(ask: pluginItem, latestRef: pluginItem.ref)
    #expect(pluginPres == .row)
    #expect(ThreadRequestPresentation.verb(for: pluginItem, presentation: pluginPres) == .review)
    #expect(ThreadRequestPresentation.standaloneReason(for: pluginItem) == nil)

    let ordinaryPres = ThreadRequestPresentation.evaluate(ask: ordinaryItem, latestRef: ordinaryItem.ref)
    if case .inlineAction = ordinaryPres {
        // Expected: ordinary card without `plugin` uses standard inline presentation.
    } else {
        Issue.record("Expected ordinary card to evaluate to .inlineAction, got \(ordinaryPres)")
    }
    #expect(ThreadRequestPresentation.standaloneReason(for: ordinaryItem) == "Nora asked for Thursday.")
}

@Test func settledPluginCardSummarizesAddedOrNotAdded() throws {
    func settledItem(optionID: String, asks: String = "add") throws -> RequestThreadItem {
        let json = """
            {
              "kind": "ask",
              "ref": "req_plugin_done",
              "at": "2026-12-29T10:00:00Z",
              "state": "settled",
              "isOpen": false,
              "requestForOwner": {
                "ref": "req_plugin_done",
                "cardVersion": "v1",
                "group": "agent question",
                "title": "Approve Gemini Live",
                "question": "Add Gemini Live?",
                "asker": "owner",
                "options": [
                  {"id": "allow", "label": "Add plugin"},
                  {"id": "deny", "label": "Don’t add", "icon": "no"}
                ],
                "clips": [],
                "likelyPeople": [],
                "links": [],
                "plugin": {
                  "id": "gemini-live",
                  "name": "Gemini Live",
                  "asks": "\(asks)",
                  "facts": [{"icon": "microphone", "title": "Hears you"}]
                },
                "answer": {
                  "at": "2026-12-29T10:01:00Z",
                  "options": ["\(optionID)"]
                }
              }
            }
            """
        return try JSONDecoder.wire.decode(RequestThreadItem.self, from: Data(json.utf8))
    }

    let added = try settledItem(optionID: "allow")
    #expect(ThreadRequestPresentation.isPluginCard(added))
    #expect(ThreadRequestPresentation.settledSummary(for: added) == "Added")

    let denied = try settledItem(optionID: "deny")
    #expect(ThreadRequestPresentation.isPluginCard(denied))
    #expect(ThreadRequestPresentation.settledSummary(for: denied) == "Not added")

    #expect(
        ThreadRequestPresentation.settledSummary(for: try settledItem(optionID: "allow", asks: "turnOn")) == "Turned on"
    )
    #expect(
        ThreadRequestPresentation.settledSummary(for: try settledItem(optionID: "deny", asks: "turnOn")) == "Kept off")
}
