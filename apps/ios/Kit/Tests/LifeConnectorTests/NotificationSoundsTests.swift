import Foundation
import LifeWire
import Synchronization
import Testing
import UserNotifications

@testable import LifeTransport

private let target = PairingTarget(origin: lifeA, clientID: "a")
private let drop = "snd_0123456789abcdef"

private func made() throws -> NotificationSounds {
    let directory = FileManager.default.temporaryDirectory.appending(path: "sounds-\(UUID().uuidString)/Sounds")
    let suite = "sounds-\(UUID().uuidString)"
    _ = try #require(UserDefaults(suiteName: suite))
    return NotificationSounds(directory: directory, suiteName: suite)
}

private func kinds(_ chosen: [String: String]) -> SettingValue { .record(chosen.mapValues(SettingValue.string)) }

private func content(_ level: UNNotificationInterruptionLevel = .active) -> UNMutableNotificationContent {
    let content = UNMutableNotificationContent()
    (content.sound, content.interruptionLevel) = (.default, level)
    return content
}

@Test func theNarrowestChoiceWins() throws {
    let sounds = try made()
    #expect(sounds.sound(own: nil, kind: "chat.message", for: target) == nil)
    #expect(sounds.save(kinds(["message": drop, "request": "default", "answer": drop]), for: target))
    #expect(sounds.sound(own: nil, kind: "chat.message", for: target) == drop)
    #expect(sounds.sound(own: "default", kind: "chat.message", for: target) == "default")
    // A ready draft is a request, and a failure an answer, until he says otherwise.
    #expect(sounds.sound(own: nil, kind: "requestForOwner.new", isDraftReady: true, for: target) == "default")
    #expect(sounds.sound(own: nil, kind: "thread.failed", for: target) == drop)
    #expect(sounds.sound(own: nil, kind: "thread.heard", for: target) == nil)
    // Another pairing's choices are not this one's.
    #expect(sounds.sound(own: nil, kind: "chat.message", for: .init(origin: lifeA, clientID: "b")) == nil)
}

@Test func onlyAChangeIsAChange() throws {
    let sounds = try made()
    #expect(!sounds.save(nil, for: target))
    #expect(sounds.save(kinds(["reminder": drop]), for: target))
    #expect(!sounds.save(kinds(["reminder": drop]), for: target))
    #expect(sounds.save(kinds([:]), for: target))
}

@Test func aSoundIsReadOnceAndNamedOnlyOnceItsFileIsHere() async throws {
    let (sounds, api) = (try made(), FakeLife())
    #expect(await !sounds.fetch(drop, from: api, for: target))
    #expect(sounds.fileName(of: drop) == nil)
    api.sounds.withLock { $0[drop] = Data("made-up audio".utf8) }
    #expect(await sounds.fetch(drop, from: api, for: target))
    #expect(sounds.fileName(of: drop) == "\(drop).wav")
    #expect(await !sounds.fetch(drop, from: api, for: target))
    #expect(api.soundAsks.withLock { $0 } == [drop, drop])
    // The system's own, and anything that is no id of Life's, never names a file or asks for one.
    for other in ["default", "../\(drop)", "Drop"] {
        #expect(await !sounds.fetch(other, from: api, for: target))
        #expect(sounds.fileName(of: other) == nil)
    }
    #expect(api.soundAsks.withLock { $0.count } == 2)
    sounds.save(kinds(["message": drop]), for: target)
    sounds.clear()
    #expect(sounds.fileName(of: drop) == nil)
    #expect(sounds.sound(own: nil, kind: "chat.message", for: target) == nil)
}

/// Ready words wait a few seconds for a sound, never for as long as a stalled link would hold them.
@Test(.timeLimit(.minutes(1))) func aSlowSoundIsLeftBehind() async throws {
    let (sounds, api) = (try made(), FakeLife())
    api.sounds.withLock { $0[drop] = Data("made-up audio".utf8) }
    api.soundDelay.withLock { $0 = .seconds(600) }
    #expect(await !sounds.fetch(drop, from: api, for: target, within: .milliseconds(20)))
    #expect(sounds.fileName(of: drop) == nil)
}

@Test func silenceAlwaysWins() async throws {
    let (sounds, api) = (try made(), FakeLife())
    api.sounds.withLock { $0[drop] = Data("made-up audio".utf8) }
    await sounds.fetch(drop, from: api, for: target)
    let named = UNNotificationSound(named: UNNotificationSoundName("\(drop).wav"))
    #expect(sounds.applying(drop, to: content()).sound == named)
    #expect(sounds.applying(nil, to: content()).sound == .default)
    #expect(sounds.applying("default", to: content()).sound == .default)
    #expect(sounds.applying("snd_ffffffffffffffff", to: content()).sound == .default)
    let silent = content()
    silent.sound = nil
    #expect(sounds.applying(drop, to: silent).sound == nil)
    #expect(sounds.applying(drop, to: content(.passive)).sound == .default)
}
