import Foundation
import LifeWire
import Testing
import Wire

@Test func pluginCardDecodesKnownAndUnknownIconsAndMissingFields() throws {
    let fullJSON = #"""
        {
          "ref": "req_plugin_1",
          "cardVersion": "v1",
          "group": "agent question",
          "title": "Approve Gemini Live",
          "question": "Add Gemini Live?",
          "asker": "owner",
          "context": "Plugin: Gemini Live (gemini-live)\nCapabilities: live_voice\nPermissions: network=[googleapis.com]",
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
              {"icon": "microphone", "title": "Hears you", "detail": "Only while you talk with it"},
              {"icon": "chat", "title": "Sees your Life chat", "detail": "Recent messages, and names close to one you say"},
              {"icon": "network", "title": "Sends this to Google", "detail": "With your own key"},
              {"icon": "computer", "title": "Runs on your computer", "detail": "Add only plugins you trust"},
              {"icon": "future_badge", "title": "Does something new"}
            ]
          }
        }
        """#

    let card = try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(fullJSON.utf8))
    let plugin = try #require(card.plugin)
    #expect(plugin.id == "gemini-live")
    #expect(plugin.name == "Gemini Live")
    #expect(plugin.description == "Talk with Life out loud.")
    #expect(plugin.appearance?.symbol == "wave")
    #expect(plugin.facts.count == 5)
    #expect(plugin.facts[0].icon == .microphone)
    #expect(plugin.facts[1].icon == .chat)
    #expect(plugin.facts[2].icon == .network)
    #expect(plugin.facts[3].icon == .computer)
    #expect(plugin.facts[4].icon == .unknown)
    #expect(plugin.facts[4].detail == nil)

    // Raw context is never surfaced on a plugin card.
    #expect(card.leadContext(beside: card.title) == nil)
    #expect(card.contextLinkTitle == nil)

    // Missing optional fields decode cleanly without failing.
    let minimalJSON = #"""
        {
          "ref": "req_plugin_2",
          "cardVersion": "v1",
          "group": "agent question",
          "title": "Approve Helper",
          "question": "Add Helper?",
          "asker": "owner",
          "options": [{"id": "allow", "label": "Add plugin"}],
          "clips": [],
          "likelyPeople": [],
          "links": [],
          "plugin": {
            "id": "helper",
            "name": "Helper",
            "asks": "add",
            "facts": [{"icon": "tool", "title": "Gives Life new tools"}]
          }
        }
        """#
    let minimal = try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(minimalJSON.utf8))
    #expect(minimal.plugin?.description == nil)
    #expect(minimal.plugin?.appearance == nil)
    #expect(minimal.plugin?.facts == [.init(icon: .tool, title: "Gives Life new tools", detail: nil)])

    // Absent `plugin` decodes to nil and preserves ordinary context behavior.
    let ordinaryJSON = #"""
        {
          "ref": "req_plain_1",
          "cardVersion": "v1",
          "group": "agent question",
          "title": "Confirm dinner",
          "question": "Book for 8pm?",
          "asker": "life",
          "context": "Nora asked for Thursday evening.",
          "options": [{"id": "yes", "label": "Book"}],
          "clips": [],
          "likelyPeople": [],
          "links": []
        }
        """#
    let ordinary = try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(ordinaryJSON.utf8))
    #expect(ordinary.plugin == nil)
    #expect(ordinary.leadContext(beside: ordinary.title) == "Nora asked for Thursday evening.")
    #expect(ordinary.contextLinkTitle != nil)
}

@Test func liveVoiceVoiceDecodesNewFieldsAndUnknownEnumsAsNil() throws {
    let json = #"""
        {
          "voices": [
            {
              "id": "fr_mtl_1",
              "name": "Warm and engaging",
              "language": "fr-CA",
              "gender": "female",
              "pitch": "medium",
              "place": "Montreal",
              "age": 53
            },
            {
              "id": "aoede",
              "name": "Aoede",
              "detail": "Soft, calm, and soothing",
              "gender": "female",
              "pitch": "high"
            },
            {
              "id": "future_voice",
              "name": "Future voice",
              "language": "ja-JP",
              "gender": "robot",
              "pitch": "ultrasonic"
            }
          ]
        }
        """#

    let decoded = try JSONDecoder.wire.decode(LiveVoiceVoicesResponse.self, from: Data(json.utf8))
    #expect(decoded.voices.count == 3)

    let first = decoded.voices[0]
    #expect(first.language == "fr-CA")
    #expect(first.gender == .female)
    #expect(first.pitch == .medium)
    #expect(first.place == "Montreal")
    #expect(first.age == 53)

    let second = decoded.voices[1]
    #expect(second.language == nil)
    #expect(second.detail == "Soft, calm, and soothing")

    let third = decoded.voices[2]
    #expect(third.language == "ja-JP")
    #expect(third.gender == nil)
    #expect(third.pitch == nil)
}

@Test func liveVoiceCatalogGroupsFiltersAndFormatsVoices() {
    let voices: [LiveVoiceVoice] = [
        LiveVoiceVoice(id: "aoede", name: "Aoede", detail: "Soft, calm, and soothing", gender: .female, pitch: .high),
        LiveVoiceVoice(id: "charon", name: "Charon", detail: "Informative and steady", gender: .male, pitch: .low),
        LiveVoiceVoice(
            id: "fr_mtl_1", name: "Warm and engaging", language: "fr-CA", gender: .female, pitch: .medium,
            place: "Montreal", age: 53),
        LiveVoiceVoice(
            id: "fr_par_1", name: "Confident and clear", language: "fr-FR", gender: .male, pitch: .low,
            place: "Paris", age: 41),
        LiveVoiceVoice(
            id: "de_1", name: "Calm and steady", language: "de-DE", gender: .male, pitch: .low,
            place: "Berlin", age: 38),
        LiveVoiceVoice(
            id: "en_1", name: "Breezy and bright", language: "en-GB", gender: .female, pitch: .high,
            place: "London", age: 29),
    ]

    let enUS = Locale(identifier: "en_US")

    // Primary language grouping: fr-CA + fr-FR merge into "fr".
    #expect(LiveVoiceCatalog.primaryLanguageCode(of: "fr-CA") == "fr")
    #expect(LiveVoiceCatalog.primaryLanguageCode(of: "fr-FR") == "fr")
    #expect(LiveVoiceCatalog.primaryLanguageCode(of: nil) == nil)

    // Language ordering: Any language first, then preferred (fr, en), then rest alphabetically (de).
    let groups = LiveVoiceCatalog.languageGroups(
        in: voices, preferredLanguages: ["fr-FR", "en-US"], locale: enUS)
    #expect(groups.map(\.code) == [nil, "fr", "en", "de"])
    #expect(groups[0].name == "Any language")
    #expect(groups[0].subtitle == "Best if you switch languages")
    #expect(groups[0].count == 2)
    #expect(groups[1].name == "French")
    #expect(groups[1].count == 2)
    #expect(groups[2].name == "English")
    #expect(groups[3].name == "German")

    // Initial language: chosen voice's language when it has one, else Any language.
    #expect(LiveVoiceCatalog.initialLanguage(in: voices, selectedVoiceID: "fr_mtl_1", locale: enUS) == "fr")
    #expect(LiveVoiceCatalog.initialLanguage(in: voices, selectedVoiceID: "aoede", locale: enUS) == nil)
    #expect(LiveVoiceCatalog.initialLanguage(in: voices, selectedVoiceID: nil, locale: enUS) == nil)

    // Places: only when the language has more than one distinct place.
    #expect(LiveVoiceCatalog.places(in: voices, forLanguage: nil).isEmpty)
    #expect(LiveVoiceCatalog.places(in: voices, forLanguage: "fr") == ["Montreal", "Paris"])
    #expect(LiveVoiceCatalog.places(in: voices, forLanguage: "de").isEmpty)

    // A chip only for what splits the language's voices: never one that finds nothing.
    #expect(LiveVoiceCatalog.genders(in: voices, forLanguage: nil) == [.female, .male])
    #expect(LiveVoiceCatalog.pitches(in: voices, forLanguage: nil) == [.low, .high])
    #expect(LiveVoiceCatalog.genders(in: voices, forLanguage: "de").isEmpty)
    let unnamed = [LiveVoiceVoice(id: "a", name: "A"), LiveVoiceVoice(id: "b", name: "B")]
    #expect(LiveVoiceCatalog.genders(in: unnamed, forLanguage: nil).isEmpty)
    #expect(LiveVoiceCatalog.pitches(in: unnamed, forLanguage: nil).isEmpty)

    // Filtering, toggling, and clearing on language change.
    var filter = LiveVoiceFilter(language: "fr")
    #expect(LiveVoiceCatalog.filter(voices, by: filter).count == 2)

    filter.toggleGender(.female)
    #expect(LiveVoiceCatalog.filter(voices, by: filter).map(\.id) == ["fr_mtl_1"])

    filter.togglePlace("Paris")
    #expect(LiveVoiceCatalog.filter(voices, by: filter).isEmpty)
    #expect(LiveVoiceCatalog.emptyMessage(forLanguage: "fr", locale: enUS) == "No voice like that in French")

    // Tapping active chip again clears it.
    filter.togglePlace("Paris")
    #expect(filter.place == nil)
    #expect(LiveVoiceCatalog.filter(voices, by: filter).map(\.id) == ["fr_mtl_1"])

    // Changing language clears secondary filters.
    filter.setLanguage("en")
    #expect(filter.gender == nil)
    #expect(filter.pitch == nil)
    #expect(filter.place == nil)
    #expect(LiveVoiceCatalog.filter(voices, by: filter).map(\.id) == ["en_1"])

    // Row subtitles.
    #expect(LiveVoiceCatalog.subtitle(for: voices[2]) == "Woman, 53, Montreal")
    #expect(LiveVoiceCatalog.subtitle(for: voices[0]) == "Woman, soft, calm, and soothing")
    #expect(LiveVoiceCatalog.countLabel(1) == "1 voice")
    #expect(LiveVoiceCatalog.countLabel(149) == "149 voices")
}
