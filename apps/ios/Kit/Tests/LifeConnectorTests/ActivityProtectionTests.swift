import CryptoKit
import Foundation
@testable import Glance
@testable import LifeTransport
import Synchronization
import Testing

func isolatedActivityKeys() -> ActivityKeys {
    let memory = Mutex<[String: ActivityBinding]>([:])
    return ActivityKeys { account, edit in
        try memory.withLock { store in
            var value = store[account]
            try edit(&value)
            store[account] = value
        }
    }
}

private enum MissingGroup: ActivityKeyDirectory {
    static var container: URL? { nil }
}

struct ActivityProtectionTests {
    @Test func activityKeyGroupResolvesSignedAndUnsignedAndRejectsUnexpandedVariables() {
        #expect(
            ActivityKeys.accessGroup(from: "TEAM123456.com.example.life.live-activity")
                == "TEAM123456.com.example.life.live-activity")
        #expect(
            ActivityEnrollment.accessGroup(from: "TEAM123456.com.example.life.live-activity")
                == "TEAM123456.com.example.life.live-activity-enrollment")
        #expect(ActivityKeys.accessGroup(from: ".com.example.life.live-activity") == "com.example.life.live-activity")
        #expect(
            ActivityEnrollment.accessGroup(from: ".com.example.life.live-activity")
                == "com.example.life.live-activity-enrollment")
        #expect(ActivityKeys.accessGroup(from: "$(AppIdentifierPrefix)com.example.life.live-activity") == nil)
        #expect(ActivityEnrollment.accessGroup(from: "$(AppIdentifierPrefix)com.example.life.live-activity") == nil)
        #expect(ActivityKeys.accessGroup(from: "") == nil)
        #expect(ActivityKeys.accessGroup(from: nil) == nil)
        #expect(ActivityEnrollment.accessGroup(from: ".") == nil)
    }

    @Test func missingGroupCannotRegister() {
        #expect(throws: (any Error).self) {
            try ActivityKeys.device(directory: nil).registration(owner: "test", enabled: true, replacing: nil, above: 0)
        }
    }

    @Test func authenticatedHostAnswerRedrawsAndOnlyTheCurrentPairCanOpenIt() throws {
        let url = LifeActivityPushContractTests.fixture.deletingLastPathComponent()
            .appending(path: "activity-deflate-vectors.json")
        let vectors = try JSONDecoder().decode([String].self, from: Data(contentsOf: url))
        let expected = try LifeActivityPushContractTests().pushed("liveActivity.typed")
        let now = try #require(expected.at)
        let keys = isolatedActivityKeys()
        let packet = ActivityPacket(v: 2, generation: 7, event: "end", sequence: 3, box: vectors[0])
        #expect(throws: (any Error).self) { try packet.open(keys: keys, now: now) }
        try keys.transaction("remote") { held in
            held = ActivityBinding(owner: "test", generation: 7, key: Data(repeating: 2, count: 32))
        }
        let state = try packet.open(keys: keys, now: now)
        #expect(state == expected)
        #expect(LifeActivityPresentation(state) == LifeActivityPresentation(expected))
        #expect(LifeActivityPresentation(state).link == LifeActivityPresentation(expected).link)
        #expect(try packet.open(keys: keys, now: now) == state)
        #expect(throws: (any Error).self) { try packet.open(keys: keys, now: now.addingTimeInterval(13 * 3600)) }
        let altered = ActivityPacket(v: 2, generation: 7, event: "start", sequence: 3, box: vectors[0])
        #expect(throws: (any Error).self) { try altered.open(keys: keys, now: now) }
        let local = try ActivityPacket.local(state, keys: keys)
        #expect(try local.open(keys: keys, now: now) == state)
        #expect(throws: (any Error).self) {
            try JSONDecoder().decode(ProtectedActivityContent<MissingGroup>.self, from: JSONEncoder().encode(state))
        }
        let clear = try AES.GCM.open(
            AES.GCM.SealedBox(combined: try #require(Data(base64Encoded: vectors[0]))),
            using: SymmetricKey(data: Data(repeating: 2, count: 32)), authenticating: Data("2|7|end|3".utf8))
        func resealed(_ binding: ActivityBinding, _ event: String, _ sequence: Int64) throws -> ActivityPacket {
            let aad = Data("2|\(binding.generation)|\(event)|\(sequence)".utf8)
            let key = try #require(binding.key)
            let sealed = try AES.GCM.seal(clear, using: SymmetricKey(data: key), authenticating: aad)
            return ActivityPacket(
                v: 2, generation: binding.generation, event: event, sequence: sequence,
                box: try #require(sealed.combined).base64EncodedString())
        }
        let rotated = try keys.binding(owner: "test", enabled: true, replacing: 7)
        #expect(throws: (any Error).self) { try resealed(rotated, "update", 2).open(keys: keys, now: now) }
        #expect(try resealed(rotated, "end", 3).open(keys: keys, now: now) == state)
        _ = try keys.binding(owner: "test", enabled: false)
        let resumed = try keys.binding(owner: "test", enabled: true)
        #expect(throws: (any Error).self) { try resealed(resumed, "update", 2).open(keys: keys, now: now) }
        #expect(try resealed(resumed, "end", 3).open(keys: keys, now: now) == state)
        try keys.forget()
        #expect(throws: (any Error).self) { try packet.open(keys: keys, now: now) }
        let next = try keys.binding(owner: "new", enabled: true)
        #expect(try resealed(next, "update", 2).open(keys: keys, now: now) == state)
        #expect(throws: (any Error).self) { try packet.open(keys: keys, now: now) }
    }

    @Test func localUpdatesFitFullTypedQuestionAndRemainIndependentOfPairing() throws {
        let keys = isolatedActivityKeys()
        let words = String(repeating: "長👨‍👩‍👧‍👦é", count: 100)
        #expect(words.count == 300)
        let state = LifeActivityState(id: UUID(), lead: .asked(state: AskedState(asked: words, phase: .sending)))
        let packet = try ActivityPacket.local(state, keys: keys)
        #expect(try JSONEncoder().encode(packet).count <= 4096)
        _ = try keys.binding(owner: "paired", enabled: true)
        try keys.forget()
        #expect(try packet.open(keys: keys, now: .now) == state)
        #expect(throws: (any Error).self) { try packet.open(keys: isolatedActivityKeys(), now: .now) }
    }

    /// The process that draws has a folder it can only read and no Keychain, as on a real iPhone.
    @Test func widgetDrawsFromTheAppsCopyAlone() throws {
        let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        let folder = directory.appending(path: "activity-keys")
        defer {
            try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder.path)
            try? FileManager.default.removeItem(at: directory)
        }
        let state = try LifeActivityPushContractTests().pushed("liveActivity.typed")
        let now = try #require(state.at)
        let copy = ActivityDrawingCopy(directory: directory)
        let widget = ActivityKeys { try copy.draw($0, edit: $1) }
        let keychain = isolatedActivityKeys()
        let app = ActivityKeys { account, edit in
            var after: ActivityBinding?
            try keychain.transaction(account) {
                try edit(&$0)
                after = $0
            }
            try copy.follow(after, account: account) {}
        }
        let local = try ActivityPacket.local(state, keys: app)
        let phone = try app.binding(owner: "phone", enabled: true, account: "local")
        let clear = try AES.GCM.open(
            AES.GCM.SealedBox(combined: try #require(Data(base64Encoded: local.box))),
            using: SymmetricKey(data: try #require(phone.key)),
            authenticating: Data("2|\(phone.generation)|local|0".utf8))
        func sealed(_ binding: ActivityBinding, _ event: String, _ sequence: Int64) throws -> ActivityPacket {
            let box = try AES.GCM.seal(
                clear, using: SymmetricKey(data: try #require(binding.key)),
                authenticating: Data("2|\(binding.generation)|\(event)|\(sequence)".utf8))
            return ActivityPacket(
                v: 2, generation: binding.generation, event: event, sequence: sequence,
                box: try #require(box.combined).base64EncodedString())
        }
        func refused(_ packet: ActivityPacket, at time: Date? = nil) {
            #expect(throws: (any Error).self) { try packet.open(keys: widget, now: time ?? now) }
        }
        let paired = try app.binding(owner: "paired-client", enabled: true)
        let start = try sealed(paired, "start", 1)
        let end = try sealed(paired, "end", 6)
        #expect(try folder.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
        #expect(ActivityDrawingCopy.options == [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        let remote = folder.appending(path: "remote")
        #expect(try !String(decoding: Data(contentsOf: remote), as: UTF8.self).contains("paired-client"))

        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: folder.path)
        #expect(try local.open(keys: widget, now: now) == state)
        #expect(try start.open(keys: widget, now: now) == state)
        #expect(try sealed(paired, "update", 5).open(keys: app, now: now) == state)
        #expect(try sealed(paired, "update", 4).open(keys: widget, now: now) == state)
        // An end the app cannot copy fails there, and the next transaction that changes nothing repairs the copy.
        #expect(throws: (any Error).self) { try end.open(keys: app, now: now) }
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder.path)
        _ = try app.binding(owner: "paired-client", enabled: true)
        #expect(try end.open(keys: widget, now: now) == state)
        refused(try sealed(paired, "update", 7))
        refused(start)
        refused(end, at: now.addingTimeInterval(13 * 3600))
        refused(ActivityPacket(v: 2, generation: paired.generation, event: "end", sequence: 7, box: end.box))
        refused(ActivityPacket(v: 2, generation: paired.generation + 1, event: "end", sequence: 6, box: end.box))
        // The widget never makes a key.
        #expect(throws: (any Error).self) { try ActivityPacket.local(state, keys: widget) }

        try Data("damaged".utf8).write(to: remote)
        refused(end)
        _ = try app.binding(owner: "paired-client", enabled: true)
        #expect(try end.open(keys: widget, now: now) == state)
        try FileManager.default.removeItem(at: remote)
        refused(end)
        _ = try app.binding(owner: "paired-client", enabled: true)
        #expect(try end.open(keys: widget, now: now) == state)

        // A withdrawn key leaves the copy even when the Keychain step after it fails.
        #expect(throws: ActivityFailure.self) {
            try copy.follow(ActivityBinding(owner: "", generation: 9, key: nil), account: "remote") {
                throw ActivityFailure.unavailable
            }
        }
        #expect(!FileManager.default.fileExists(atPath: remote.path))
        _ = try app.binding(owner: "paired-client", enabled: true)
        _ = try app.binding(owner: "paired-client", enabled: false)
        #expect(!FileManager.default.fileExists(atPath: remote.path))
        _ = try app.binding(owner: "paired-client", enabled: true)
        try app.forget()
        #expect(!FileManager.default.fileExists(atPath: remote.path))
        #expect(try local.open(keys: widget, now: now) == state)
    }

    @Test func olderAndConflictingStatesAndReopeningAnEndFail() throws {
        let state = try LifeActivityPushContractTests().pushed("liveActivity.typed")
        let now = try #require(state.at)
        var held = ActivityBinding(owner: "test", generation: 7, key: Data(repeating: 2, count: 32))
        func accept(_ sequence: Int64, _ event: String, _ byte: UInt8) throws {
            let packet = ActivityPacket(v: 2, generation: 7, event: event, sequence: sequence, box: "")
            try held.accept(packet, state: state, digest: Data([byte]), now: now)
        }
        try accept(2, "update", 2)
        #expect(throws: (any Error).self) { try accept(1, "start", 1) }
        #expect(throws: (any Error).self) { try accept(2, "update", 3) }
        try accept(3, "end", 3)
        #expect(throws: (any Error).self) { try accept(4, "update", 4) }
    }
}
