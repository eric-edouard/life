import Foundation
import LifeWire

/// One encrypted device journal per Vault, outside the pairing's disposable linked rows.
struct VaultCopies: Codable {
    let wrapped: Data
    private(set) var saves: CodeSaves
    var labels: [String: MessageVault.Row] = [:]
    private(set) var pending: CodeSaves.Change?
    private(set) var cancelling: CodeSaves.Change?

    // A different vault on the same computer rules out a committed first save.
    func canAdopt(sameComputer: Bool) -> Bool {
        pending == nil && saves.records.isEmpty && saves.deleted.isEmpty && labels.isEmpty
            && (cancelling == nil || (sameComputer && cancelling?.remove == nil))
    }

    static func enroll(
        _ recovery: VaultRecovery, key: any VaultKey, at file: URL, reason: String, sameComputer: Bool = false
    ) throws -> Self {
        if FileManager.default.fileExists(atPath: file.path) {
            let previous = try JSONDecoder().decode(Self.self, from: Data(contentsOf: file))
            guard previous.canAdopt(sameComputer: sameComputer), previous.saves.vault != recovery.identity
            else { throw VaultFailure.stale }
        }
        try key.enroll()
        let wrapped = try key.seal(Data(recovery.code.utf8))
        let copies = Self(wrapped: wrapped, saves: CodeSaves(vault: recovery.identity, records: [], deleted: []))
        guard try copies.unlock(key, reason: reason).identity == recovery.identity else { throw VaultFailure.stale }
        try copies.write(to: file)
        return copies
    }

    func unlock(_ key: any VaultKey, reason: String) throws -> VaultRecovery {
        let bytes = try key.open(wrapped, reason: reason)
        guard let code = String(bytes: bytes, encoding: .utf8) else { throw VaultFailure.stale }
        let recovery = try VaultRecovery(code: code)
        guard recovery.identity == saves.vault else { throw VaultFailure.stale }
        return recovery
    }

    func write(to file: URL) throws {
        var folder = file.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var policy = URLResourceValues()
        policy.isExcludedFromBackup = true
        try folder.setResourceValues(policy)
        try JSONEncoder().encode(self).write(to: file, options: .atomic)
    }

    mutating func prepare(_ record: CodeSaves.Record, replacing old: String?, using recovery: VaultRecovery) throws {
        guard pending == nil, cancelling == nil, recovery.identity == saves.vault, !saves.deleted.contains(record.id),
            !saves.records.contains(where: { $0.id == record.id })
        else { throw VaultFailure.stale }
        let next = try recovery.restore(record).message
        if let old {
            guard let prior = saves.records.first(where: { $0.id == old }),
                try recovery.restore(prior).message.id == next.id
            else { throw VaultFailure.stale }
        }
        pending = .init(vault: saves.vault, save: record, remove: old)
    }

    mutating func remove(_ id: String) throws {
        if pending?.save?.id == id {
            cancelling = pending
            pending = nil
            return
        }
        if !saves.records.contains(where: { $0.id == id }) {
            throw VaultFailure.stale
        }
        saves.records.removeAll { $0.id == id }
        labels.removeValue(forKey: id)
        saves.deleted.append(id)
    }

    // Persist this state before sending changes. Only a subsequent read can clear pending.
    mutating func reconcile(_ remote: CodeSaves?, using recovery: VaultRecovery) throws -> [CodeSaves.Change] {
        let vault = saves.vault
        let host = remote ?? CodeSaves(vault: vault, records: [], deleted: [])
        let ids = host.records.map(\.id) + host.deleted
        guard vault == recovery.identity, host.vault == vault, Set(ids).count == ids.count,
            ids.allSatisfy({ $0.wholeMatch(of: /[0-9a-f]{32}/) != nil })
        else { throw VaultFailure.stale }
        let deleted = Set(saves.deleted + host.deleted)
        saves.deleted = deleted.sorted()
        labels = labels.filter { !deleted.contains($0.key) }
        saves.records.removeAll { deleted.contains($0.id) }
        var records = Dictionary(uniqueKeysWithValues: saves.records.map { ($0.id, $0) })
        for record in host.records where !deleted.contains(record.id) {
            if let local = records[record.id] {
                guard local == record else { throw VaultFailure.stale }
            } else {
                _ = try recovery.restore(record)
                records[record.id] = record
            }
        }
        var changes = deleted.subtracting(host.deleted).map { CodeSaves.Change(vault: vault, save: nil, remove: $0) }
        let present = Set(host.records.map(\.id))
        for record in saves.records where !present.contains(record.id) {
            changes.append(.init(vault: vault, save: record, remove: nil))
        }
        if let pending = cancelling ?? pending, let save = pending.save {
            if let echoed = records[save.id] {
                guard echoed == save, pending.remove.map(deleted.contains) ?? true else { throw VaultFailure.stale }
            }
            if deleted.contains(save.id) || records[save.id] != nil {
                self.pending = nil
                cancelling = nil
            } else if cancelling != nil {
                changes.append(.init(vault: vault, save: nil, remove: save.id, unlessCommitted: true))
            } else if pending.remove.map({ !deleted.contains($0) }) ?? true {
                changes.append(pending)
            }
        }
        saves.records = records.values.sorted { $0.id < $1.id }
        return changes
    }
}

extension VaultCopies {
    /// The caller pins both operations to the authenticated pairing for this visit.
    mutating func sync(
        at file: URL, using recovery: VaultRecovery,
        initial: CodeSaves? = nil, read: @Sendable () async throws -> CodeSaves?,
        send: @Sendable (CodeSaves.Change) async throws -> Void
    ) async throws {
        try write(to: file)
        for attempt in 0...1 {
            try Task.checkCancellation()
            let host: CodeSaves?
            if attempt == 0, let initial { host = initial } else { host = try await read() }
            try Task.checkCancellation()
            let changes: [CodeSaves.Change]
            do {
                changes = try reconcile(host, using: recovery)
            } catch {
                // A malformed new record must not undo a deletion we already learned.
                try write(to: file)
                throw error
            }
            try write(to: file)
            if changes.isEmpty { return }
            guard attempt == 0 else { throw VaultFailure.stale }
            for change in changes {
                try Task.checkCancellation()
                do {
                    try await send(change)
                } catch MCPError.failed("Encrypted save not confirmed") where change.unlessCommitted == true {
                    // The save may have won the race. Read back before resolving cancellation.
                }
            }
        }
    }
}
