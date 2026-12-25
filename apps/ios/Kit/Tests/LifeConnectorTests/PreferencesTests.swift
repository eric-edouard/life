import Foundation
import Testing
import Wire

@testable import LifeWire

private let sampleReadInstructionsJSON = #"""
    {
      "groups": [
        {
          "kind": "all",
          "title": "Everything",
          "lines": [
            {
              "id": "ins_pers_2",
              "scope": "life:personality",
              "label": "Life follows this",
              "text": "Be warm and direct. Be playful, even during technical work.",
              "said": "Be more playful, even during technical work",
              "at": "2026-12-24T10:00:00Z",
              "via": "chat"
            },
            {
              "id": "ins_other",
              "scope": "life:personality:extra",
              "label": "Life follows this",
              "text": "Keep calendar titles short.",
              "said": "Keep calendar titles short.",
              "at": "2026-12-23T09:00:00Z"
            },
            {
              "id": "ins_perm",
              "scope": "all",
              "about": "all",
              "effect": "ask-before-send",
              "label": "Always ask before sending",
              "text": "Always ask before sending.",
              "said": "Always ask before sending.",
              "at": "2026-12-20T09:00:00Z",
              "deciding": true
            }
          ]
        }
      ],
      "history": [
        {
          "id": "ins_pers_1",
          "scope": "A previous tone instruction",
          "label": "Life follows this",
          "text": "Be warm and direct. Speak plainly.",
          "said": "Speak plainly",
          "at": "2026-12-22T12:00:00Z",
          "replacedBy": "ins_pers_2"
        },
        {
          "id": "ins_fmt_1",
          "scope": "life:format",
          "label": "Life follows this",
          "text": "Start with one sentence.",
          "said": "Start with one sentence.",
          "at": "2026-12-21T08:00:00Z",
          "until": "2026-12-21T08:00:00Z",
          "via": "tap"
        },
        {
          "id": "ins_unrelated_old",
          "scope": "all",
          "label": "Life follows this",
          "text": "Old general note.",
          "said": "Old general note.",
          "at": "2026-12-19T08:00:00Z"
        }
      ],
      "preferences": [
        {
          "key": "personality",
          "title": "Personality",
          "scope": "life:personality",
          "defaultText": "Be warm and direct. Own your mistakes.",
          "current": "Be warm and direct. Be playful, even during technical work.",
          "line": "ins_pers_2"
        },
        {
          "key": "format",
          "title": "Replies",
          "scope": "life:format",
          "defaultText": "Lead with the answer. Keep it brief.",
          "current": "Lead with the answer. Keep it brief."
        }
      ]
    }
    """#

@Test func decodesPreferencesRetainsAllLinesAndFiltersExactScopesOnly() throws {
    let view = try InstructionsView.parsed(sampleReadInstructionsJSON)
    let prefs = view.preferences
    #expect(prefs.map(\.key) == ["personality", "format"])
    #expect(prefs.map(\.isCustomized) == [true, false])
    #expect(view.preference("personality")?.line == "ins_pers_2")
    #expect(view.preference("format")?.line == nil)

    // Raw groups and history retain every line.
    #expect(view.groups.flatMap(\.lines).map(\.id) == ["ins_pers_2", "ins_other", "ins_perm"])
    #expect((view.history ?? []).map(\.id) == ["ins_pers_1", "ins_fmt_1", "ins_unrelated_old"])

    // Exact scope filtering removes only exact preference scopes, never similar scopes or permissions.
    #expect(view.genericLines.map(\.id) == ["ins_other", "ins_perm"])
    #expect(view.genericHistory.map(\.id) == ["ins_unrelated_old"])

    // History by exact server scope, no inference.
    let personality = try #require(view.preference("personality"))
    let format = try #require(view.preference("format"))
    #expect(view.preferenceHistory(for: personality).map(\.id) == ["ins_pers_2", "ins_pers_1"])
    #expect(view.preferenceHistory(for: format).map(\.id) == ["ins_fmt_1"])
}

@Test func preferenceWriteRequestsUseExactScopeTapNoEffectsAndReplacesLine() throws {
    let view = try InstructionsView.parsed(sampleReadInstructionsJSON)
    let personality = try #require(view.preference("personality"))
    let format = try #require(view.preference("format"))

    // Editing a customized preference replaces its current line with no effect.
    let editCustom = try #require(personality.saveRequest(text: "  Be warm and concise.  "))
    #expect(editCustom.scope == "life:personality")
    #expect(editCustom.text == "Be warm and concise.")
    #expect(editCustom.said == "Be warm and concise.")
    #expect(editCustom.replaces == "ins_pers_2")
    #expect(editCustom.effect == nil && editCustom.about == nil && editCustom.until == nil && editCustom.restore == nil)
    #expect(editCustom.via == "tap")

    // Editing a default preference sends replaces: nil.
    let editDefault = try #require(format.saveRequest(text: "Use bullet points."))
    #expect(editDefault.scope == "life:format")
    #expect(editDefault.replaces == nil)
    #expect(editDefault.effect == nil && editDefault.until == nil && editDefault.via == "tap")

    // Empty or unchanged edits return nil.
    #expect(personality.saveRequest(text: "   \n ") == nil)
    #expect(personality.saveRequest(text: personality.current) == nil)

    // Saving text equal to defaultText resets an active override via until: "now".
    let saveAsDefault = try #require(personality.saveRequest(text: personality.defaultText))
    #expect(saveAsDefault.until == "now" && saveAsDefault.replaces == "ins_pers_2" && saveAsDefault.effect == nil)

    // Resetting sends until: "now" for customized, nil for default.
    let resetCustom = try #require(personality.resetRequest())
    #expect(
        resetCustom.scope == "life:personality" && resetCustom.until == "now" && resetCustom.replaces == "ins_pers_2")
    #expect(resetCustom.effect == nil && resetCustom.about == nil && resetCustom.via == "tap")
    #expect(format.resetRequest() == nil)
}

@Test func preferenceRestoreAndUndoCopyPriorTextAsNewRevision() throws {
    let view = try InstructionsView.parsed(sampleReadInstructionsJSON)
    let personality = try #require(view.preference("personality"))
    let format = try #require(view.preference("format"))

    // Restore onto customized preference replaces current line without using `restore`.
    let restoreOnCustom = try #require(personality.restoreRequest(text: "Be warm and direct. Speak plainly."))
    #expect(restoreOnCustom.scope == "life:personality")
    #expect(restoreOnCustom.text == "Be warm and direct. Speak plainly.")
    #expect(restoreOnCustom.said == "Be warm and direct. Speak plainly.")
    #expect(restoreOnCustom.replaces == "ins_pers_2")
    #expect(restoreOnCustom.restore == nil && restoreOnCustom.effect == nil && restoreOnCustom.until == nil)

    // Restore onto default preference creates a new revision with replaces: nil.
    let restoreOnDefault = try #require(format.restoreRequest(text: "Start with one sentence."))
    #expect(restoreOnDefault.scope == "life:format")
    #expect(restoreOnDefault.replaces == nil && restoreOnDefault.restore == nil && restoreOnDefault.effect == nil)

    // Undo to a customized prior snapshot copies its wording replacing current line.
    let customSnapshot = PreferenceSnapshot(of: personality)
    let undoAfterReset = try #require(
        InstructionsView.Preference(
            key: "personality", title: "Personality", scope: "life:personality",
            defaultText: personality.defaultText, current: personality.defaultText, line: nil
        ).undoRequest(to: customSnapshot)
    )
    #expect(undoAfterReset.text == personality.current && undoAfterReset.replaces == nil && undoAfterReset.until == nil)

    // Undo back to default sends until: "now" replacing current line.
    let defaultSnapshot = PreferenceSnapshot(of: format)
    let customizedFormat = InstructionsView.Preference(
        key: "format", title: "Replies", scope: "life:format",
        defaultText: format.defaultText, current: "One line only.", line: "ins_fmt_2"
    )
    let undoToDefault = try #require(customizedFormat.undoRequest(to: defaultSnapshot))
    #expect(
        undoToDefault.scope == "life:format" && undoToDefault.until == "now" && undoToDefault.replaces == "ins_fmt_2")
}

@Test func resetAllOnlyResetsPersonalityAndFormatAndReportsPartialFailuresAccurately() async throws {
    let personality = InstructionsView.Preference(
        key: "personality", title: "Personality", scope: "life:personality",
        defaultText: "Default P.", current: "Custom P.", line: "ins_p"
    )
    let format = InstructionsView.Preference(
        key: "format", title: "Replies", scope: "life:format",
        defaultText: "Default F.", current: "Custom F.", line: "ins_f"
    )
    let other = InstructionsView.Preference(
        key: "other", title: "Other", scope: "life:other",
        defaultText: "Default O.", current: "Custom O.", line: "ins_o"
    )

    // Partial failure: Personality succeeds, Replies fails, Other is never touched.
    var sentScopes: [String] = []
    let partial = await PreferenceReset.run(targets: [personality, format, other]) { req in
        sentScopes.append(req.scope)
        #expect(req.until == "now" && req.effect == nil && req.via == "tap")
        return req.scope == "life:format" ? "This preference changed." : nil
    }
    #expect(sentScopes == ["life:personality", "life:format"])
    #expect(partial.isPartialFailure)
    #expect(partial.succeeded.map(\.key) == ["personality"])
    #expect(partial.failed.map(\.preference.key) == ["format"])
    let message = try #require(partial.failureMessage)
    #expect(message.contains("Reset Personality"))
    #expect(message.contains("Replies: This preference changed."))

    // All succeed.
    let full = await PreferenceReset.run(targets: [personality, format]) { _ in nil }
    #expect(full.allSucceeded && !full.isPartialFailure && full.failureMessage == nil)
    #expect(full.succeeded.map(\.key) == ["personality", "format"])

    // All fail.
    let none = await PreferenceReset.run(targets: [personality]) { _ in "Offline." }
    #expect(none.succeeded.isEmpty && !none.isPartialFailure)
    #expect(none.failureMessage == "Couldn’t reset Personality. Offline.")
}

@Test func preferenceDiffPreservesVerbatimTextHighlightsAdditionsAndFindsRemovals() {
    let defaultText = "Be warm and direct. Speak plainly. Own your mistakes."
    let current = "Be warm and direct. Be playful, even during technical work. Own your mistakes."
    let diff = PreferenceDiff(current: current, defaultText: defaultText)

    #expect(diff.segments.map(\.text).joined() == current)
    #expect(diff.hasPartialHighlights)
    #expect(
        diff.segments.filter(\.isChanged).map { $0.text.trimmingCharacters(in: .whitespaces) } == [
            "Be playful, even during technical work."
        ])
    #expect(diff.removedFromDefault == ["Speak plainly."])
}

@Test internal func learnedSkillTapCarriesRevisionAndNoPermission() throws {
    let source: String =
        #"{"id":"lsk_111111111111","at":"2026-12-01T10:00:00.000Z","description":"When scheduling","reason":"Short replies","text":"One time","status":"disabled","refs":["dec_111111111111"]}"#
    let skill: InstructionsView.LearnedSkill = try JSONDecoder().decode(
        InstructionsView.LearnedSkill.self,
        from: Data(source.utf8)
    )
    #expect(skill.status == .disabled)
    let request: InstructionRequest = try #require(skill.request(.edited, text: "Two times"))
    #expect(request.skillChange?.revision == skill.at)
    #expect(request.skillChange?.text == "Two times")
    #expect(request.effect == nil && request.about == nil && request.replaces == nil)
    #expect(try #require(skill.request(.removed)).skillChange?.kind == .removed)
}

@Test internal func unknownLearnedSkillStatusDecodesAndFailsClosed() throws {
    let payload: String = #"""
        {
          "groups": [],
          "preferences": [],
          "skills": [
            {
              "id": "lsk_unknown_status",
              "at": "2026-12-01T10:00:00.000Z",
              "description": "Retired skill",
              "reason": "Old evidence",
              "text": "Do not mutate",
              "status": "retired",
              "refs": []
            },
            {
              "id": "lsk_removed_status",
              "at": "2026-12-01T10:00:00.000Z",
              "description": "Removed skill",
              "reason": "Owner removed",
              "text": "Can only restore",
              "status": "removed",
              "refs": []
            }
          ]
        }
        """#
    let view: InstructionsView = try InstructionsView.parsed(payload)
    #expect(view.skills.count == 2)

    let unknownSkill: InstructionsView.LearnedSkill = try #require(view.skills.first { $0.id == "lsk_unknown_status" })
    #expect(unknownSkill.status == .unknown)
    #expect(unknownSkill.request(.enabled) == nil)
    #expect(unknownSkill.request(.disabled) == nil)
    #expect(unknownSkill.request(.edited, text: "Updated") == nil)
    #expect(unknownSkill.request(.removed) == nil)

    let removedSkill: InstructionsView.LearnedSkill = try #require(view.skills.first { $0.id == "lsk_removed_status" })
    #expect(removedSkill.status == .removed)
    #expect(removedSkill.request(.enabled)?.skillChange?.kind == .enabled)
    #expect(removedSkill.request(.disabled) == nil)
    #expect(removedSkill.request(.edited, text: "Updated") == nil)
    #expect(removedSkill.request(.removed) == nil)
}
