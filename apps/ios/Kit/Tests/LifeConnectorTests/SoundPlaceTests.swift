import Foundation
import LifeMessaging
import LifeNavigation
import LifeWire
import Testing
import Wire

private let chat = ChatRef("chat:whatsapp|crew@g.us")

private func view(_ kinds: String = "{}") throws -> SettingsView {
    try SettingsView.parsed(
        """
        {"sections":[],"settings":[{"key":"phone.notificationSounds","label":"Sounds","section":"notifications",
        "control":{"kind":"page"},"default":{},"value":\(kinds),"isChanged":true,
        "sounds":[{"id":"snd_0000000000000001","name":"Drop"},{"id":"snd_0000000000000002","name":"Knock"}]}],
        "ownSounds":{"people":[{"ref":"person:nora","name":"Nora","partyKind":"person","picture":null,
        "sound":"snd_0000000000000002"}],"chats":[{"ref":"chat:whatsapp|crew@g.us","name":"Crew","source":"whatsapp",
        "isGroup":true,"picture":null,"sound":"default"}],"sources":{"telegram":"snd_0000000000000001"}}}
        """)
}

/// Each place says what it plays: its own choice by name, else whose it follows.
@Test internal func soundPlacesSayWhatTheyPlay() throws {
    let chat = try #require(chat)
    let view = try view(#"{"message":"snd_0000000000000001","answer":"default","failure":"default"}"#)
    func words(_ place: SoundPlace) -> String { place.words(for: place.chosen(in: view), in: view) }
    #expect(words(.kind("message")) == "Drop")
    #expect(words(.kind("reminder")) == "Default")
    // The default chosen where nothing wider exists is the same as nothing chosen.
    #expect(SoundPlace.kind("answer").chosen(in: view) == nil)
    #expect(words(.kind("failure")) == "Default")
    #expect(words(.kind("draftReady")) == "Same as Questions from Life")
    #expect(words(.source("telegram", name: "Telegram")) == "Drop")
    #expect(words(.source("whatsapp", name: "WhatsApp")) == "Same as Messages")
    #expect(words(.person(ref: "person:nora", name: "Nora")) == "Knock")
    #expect(words(.person(ref: "person:sam", name: "Sam")) == "Same as other messages")
    #expect(words(.chat(ref: chat, name: "Crew")) == "Default")
    #expect(view.setting("phone.notificationSounds").flatMap { $0.words($0.value) } == "Default, Drop")
    // One the read doesn't name is never said to be the default.
    let gone: SettingValue = .record(["message": .string("snd_00000000000000ff")])
    #expect(view.setting("phone.notificationSounds")?.words(gone) == "Unknown")
}

/// Exactly one of a place's choices is the one it has, and clearing it is always among them.
@Test internal func soundPlacesOfferEverySound() throws {
    let view = try view()
    #expect(SoundPlace.kind("message").options(in: view).map(\.name) == ["Default", "Drop", "Knock"])
    let person = SoundPlace.person(ref: "person:nora", name: "Nora")
    let options = person.options(in: view)
    #expect(options.map(\.name) == ["Same as other messages", "Default", "Drop", "Knock"])
    #expect(options.map(\.isPlayable) == [false, false, true, true])
    #expect(options.filter { $0.sound == person.chosen(in: view) }.map(\.name) == ["Knock"])
    #expect(options.first?.sound == nil)
}

/// A mark's sound is sent alone, cleared as `null`, and only Life's own word says it was kept.
@Test internal func aSoundIsOneMark() throws {
    let chat = try #require(chat)
    let scope = try #require(SoundPlace.chat(ref: chat, name: "Crew").scope)
    let cleared = String(bytes: try JSONEncoder().encode(ChatMarksChange(scope, sound: .clear)), encoding: .utf8)
    #expect(cleared?.contains(#""sound":null"#) == true)
    let kept = #"{"marks":[{"scope":"person:nora","sound":"default"}]}"#
    try ChatListStore.confirm(kept, sound: "default")
    #expect(throws: (any Error).self) { try ChatListStore.confirm(kept, sound: nil) }
    #expect(throws: (any Error).self) { try ChatListStore.confirm("{}", sound: nil) }
}
