import Foundation
import MacRecovery
import Sparkle

struct UpdateStatus: Codable {
    var platform = "mac"
    var current: String
    var phase = "current"
    var target: String?
    var notes: String?
    var offerId: String?
    var deferred: Bool?
    var at: Int64 = 0
}

struct Decision: Codable {
    enum Action: String, Codable { case update, later }
    let offerId: String
    let action: Action
    let at: Int64
}

@MainActor final class UpdateSession {
    let started = Files.now
    let root: URL
    var status: UpdateStatus
    private var issued: Int64 = 0
    private var answer: ((SPUUserUpdateChoice) -> Void)?
    private(set) var generation = UUID()
    private(set) var remote: Transaction?
    var candidate: Transaction?
    var size: UInt64 = 0
    var ready = false

    init(root: URL = Files.root) {
        self.root = root
        status = UpdateStatus(
            current: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
    }

    var canPublish: Bool { root != Files.root || Bundle.main.bundleURL.path == Files.app.path }

    func takeCheck(enabled: Bool, now: Int64) -> Bool {
        let file = root.appending(path: "check.json")
        let requested = Files.read(Int64.self, file)
        guard unlink(file.path) == 0, enabled, remote == nil, let requested,
            requested > 0, requested <= now, now - requested < 60000
        else { return false }
        return ["current", "desktop", "available", "updated", "rolledBack", "failed"].contains(status.phase)
    }

    func endDownload() {
        guard ["downloading", "waiting"].contains(status.phase) else { return }
        if remote != nil {
            fail()
        } else {
            status.phase = "desktop"
            status.deferred = true
        }
    }

    func publish() {
        guard canPublish else { return }
        status.at = Files.now
        try? Files.save(status, root.appending(path: "status.json"))
    }

    func disable() {
        candidate = nil
        status = UpdateStatus(current: status.current)
        if remote != nil { fail() }
    }

    func offer(target: String, notes: String?, eligible: Bool, reply: @escaping (SPUUserUpdateChoice) -> Void) -> UUID {
        let old = answer
        generation = UUID(); answer = reply
        status = UpdateStatus(
            current: status.current, phase: eligible ? "available" : "desktop", target: target,
            notes: notes.map { String(decoding: $0.utf16.prefix(1999), as: UTF16.self) })
        if eligible { rotate() }
        publish()
        old?(.dismiss)
        return generation
    }

    func rotate() {
        status.offerId = UUID().uuidString.lowercased()
        issued = Files.now
    }

    func take(_ id: UUID) -> ((SPUUserUpdateChoice) -> Void)? {
        guard generation == id, let answer else { return nil }
        self.answer = nil; status.offerId = nil; candidate = nil
        return answer
    }

    func choice(now: Int64) -> Decision.Action? {
        guard let id = status.offerId else { return nil }
        let file = root.appending(path: "decision-\(id).json")
        let decision = Files.read(Decision.self, file)
        if decision != nil || FileManager.default.fileExists(atPath: file.path) {
            guard unlink(file.path) == 0 else { return nil }
        }
        guard now >= issued, now - issued < 60000 else { rotate(); return nil }
        guard let decision else { return nil }
        guard decision.offerId == id, decision.at >= issued, decision.at <= now, now - decision.at < 60000
        else { rotate(); return nil }
        status.offerId = nil
        return decision.action
    }

    func begin(_ tx: Transaction) {
        remote = tx; status.phase = "waiting"; publish()
    }

    func fail() {
        if let remote {
            try? Files.save(remote.id, root.appending(path: remote.id.uuidString).appending(path: "cancel"))
        }
        status.phase = "failed"; status.offerId = nil; publish()
    }

    func reset() {
        generation = UUID(); answer = nil; remote = nil; candidate = nil; ready = false; status.offerId = nil
    }
}
