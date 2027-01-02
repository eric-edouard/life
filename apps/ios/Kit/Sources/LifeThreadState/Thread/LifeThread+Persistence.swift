import Foundation
import LifeCache
import LifeWire

extension LifeThread {
    struct Kept: Codable, Sendable {
        var pending: [ThreadEntry]
        var wire: [ThreadWireEntry]
        var changes: [PhoneChange]?
        var known: [PhoneChange.Key: PhoneChange.Value]?
        var read: String?
        var readAt: Date?
        var rowIDs: [Int: UUID]?
        var rowInputs: [Int: MainSessionRequest.Input]?
        /// What Life's reads said he deleted: kept so a kept notification exchange never brings one back after a relaunch.
        var deletedIDs: [Int]?
        var deletedKeys: [String]?
        /// Wake cancellations waiting to reach the host so offline/reconnecting cancels survive app restart.
        var pendingWakeCancels: [PendingWakeCancel]?
        var readThrough: Date?
        var notificationStops: Set<NotificationStop>?
        var owedStops: [UUID: OwedStop]?
        /// Follow-up messages queued behind an active turn, persisted so closing the app never drops them.
        var queuedAsks: [QueuedAsk]?
    }

    /// A file still locked stays authoritative until unlock; one that no longer decodes counts as none.
    public func restoreIfNeeded() {
        guard !restored, let cache else { return }
        guard var saved: Kept = cache.loadJSON(Self.key, restored: &restored) else { return }
        // Keep changes made during a locked launch. Interrupted sends that never left go back to waiting;
        // ones that may have reached Life stay sending so they cannot be withdrawn as waiting and rejoin with the same key.
        for idx in saved.pending.indices {
            let wasStopping = saved.pending[idx].isStopping
            saved.pending[idx].isStopping = nil
            guard saved.pending[idx].phase == .sending else { continue }
            if wasStopping == true {
                saved.pending[idx].phase = .stopped
            } else if let stop = saved.owedStops?[saved.pending[idx].id] {
                if stop.isConfirmed { saved.pending[idx].phase = .stopped }
            } else if saved.pending[idx].mayHaveGone != true {
                saved.pending[idx].phase = .waiting
            }
        }
        notificationStops.formUnion(saved.notificationStops ?? [])
        owedStops.merge(saved.owedStops ?? [:]) { current, _ in current }
        pending = saved.pending + pending
        if wire.isEmpty { wire = saved.wire }
        changes = (saved.changes ?? []).filter { prior in !changes.contains { $0.key == prior.key } } + changes
        known.merge(saved.known ?? [:]) { current, _ in current }
        rowIDs.merge(saved.rowIDs ?? [:]) { current, _ in current }
        rowInputs.merge(saved.rowInputs ?? [:]) { current, _ in current }
        if keptRead == nil, let read = saved.read, let at = saved.readAt { keptRead = (read, at) }
        deletedIDs.formUnion(saved.deletedIDs ?? [])
        deletedKeys.formUnion(saved.deletedKeys ?? [])
        for item in saved.pendingWakeCancels ?? [] where pendingWakeCancels[item.cancel] == nil {
            pendingWakeCancels[item.cancel] = item.at
        }
        if readThrough == nil { readThrough = saved.readThrough }
        if let savedQueued = saved.queuedAsks, !savedQueued.isEmpty {
            let existing = Set(queuedAsks.map(\.id))
            queuedAsks = savedQueued.filter { !existing.contains($0.id) } + queuedAsks
        }
        restored = true
        clearEndedStops()
        forgetDeleted()
    }

    func save() {
        restoreIfNeeded()
        guard cache == nil || restored else { return }
        guard !suppressesDiskCache() else { return }
        // Trim only what is persisted to disk; in-memory scrolled-back history and stable row IDs stay intact for the
        // current session so pagination never loses loaded turns when a save fires.
        if pending.count > Self.kept { pending = Array(pending.suffix(Self.kept)) }
        let keptWire: [ThreadWireEntry]
        if wire.count > Self.kept {
            var trimmed: [ThreadWireEntry] = Array(wire.suffix(Self.kept))
            if let pinned: Int = pinnedEntryID {
                let keptIDs: Set<Int> = Set(trimmed.map(\.id))
                let extra: [ThreadWireEntry] =
                    wire.filter { ($0.id == pinned || $0.follows == pinned) && !keptIDs.contains($0.id) }
                if !extra.isEmpty { trimmed = (extra + trimmed).sorted { $0.at < $1.at } }
            }
            keptWire = trimmed
        } else {
            keptWire = wire
        }
        let held: Set<Int> = Set(keptWire.map(\.id))
        let keptRowIDs: [Int: UUID] = rowIDs.filter { held.contains($0.key) }
        let keptRowInputs: [Int: MainSessionRequest.Input] = rowInputs.filter { held.contains($0.key) }
        guard let cache else { return }
        let kept = Kept(
            pending: pending.filter { $0.pressId == nil }, wire: keptWire, changes: changes, known: known,
            read: keptRead?.text,
            readAt: keptRead?.at, rowIDs: keptRowIDs, rowInputs: keptRowInputs, deletedIDs: deletedIDs.sorted(),
            deletedKeys: deletedKeys.sorted(),
            pendingWakeCancels: pendingWakeCancels.isEmpty
                ? nil
                : pendingWakeCancels.map { PendingWakeCancel(cancel: $0.key, at: $0.value) },
            readThrough: readThrough,
            notificationStops: notificationStops.isEmpty ? nil : notificationStops,
            owedStops: owedStops.isEmpty ? nil : owedStops,
            queuedAsks: queuedAsks.isEmpty ? nil : queuedAsks
        )
        // Encode and write off the main actor, one save after another so an older one never lands last;
        // the gate drops a save that `startOver()` cleared.
        let gate: ReadCache.WriteGate = cache.writeGate()
        let previous: Task<Void, Never>? = writing
        writing = Task {
            await previous?.value
            await kept.write(key: Self.key, gate: gate)
        }
    }

    /// Waits until every save made so far is on disk.
    public func savesWritten() async { await writing?.value }
}

extension LifeThread.Kept {
    /// Encodes and writes off the main actor.
    @concurrent fileprivate func write(key: String, gate: ReadCache.WriteGate) async {
        let data: Data
        do {
            data = try JSONEncoder().encode(self)
        } catch {
            return
        }
        await gate.store(String(decoding: data, as: UTF8.self), key: key)
    }

    /// A kept change whose key this build no longer has (a setting removed) is dropped, never the whole cache.
    private struct Known: Decodable {
        let change: PhoneChange?
        init(from decoder: any Decoder) { change = try? PhoneChange(from: decoder) }
    }

    internal init(from decoder: any Decoder) throws {
        let container: KeyedDecodingContainer<CodingKeys> = try decoder.container(keyedBy: CodingKeys.self)
        pending = try container.decode([ThreadEntry].self, forKey: .pending)
        wire = try container.decode([ThreadWireEntry].self, forKey: .wire)
        changes = try container.decodeIfPresent([Known].self, forKey: .changes)?.compactMap(\.change)
        // Last states only: one with a key this build dropped is forgotten whole, and each is noted again.
        known = try? container.decodeIfPresent([PhoneChange.Key: PhoneChange.Value].self, forKey: .known)
        read = try container.decodeIfPresent(String.self, forKey: .read)
        readAt = try container.decodeIfPresent(Date.self, forKey: .readAt)
        rowIDs = try container.decodeIfPresent([Int: UUID].self, forKey: .rowIDs)
        rowInputs = try container.decodeIfPresent([Int: MainSessionRequest.Input].self, forKey: .rowInputs)
        deletedIDs = try container.decodeIfPresent([Int].self, forKey: .deletedIDs)
        deletedKeys = try container.decodeIfPresent([String].self, forKey: .deletedKeys)
        pendingWakeCancels = try? container.decodeIfPresent(
            [LifeThread.PendingWakeCancel].self, forKey: .pendingWakeCancels)
        readThrough = try container.decodeIfPresent(Date.self, forKey: .readThrough)
        notificationStops = try container.decodeIfPresent(
            Set<LifeThread.NotificationStop>.self, forKey: .notificationStops)
        owedStops = try container.decodeIfPresent([UUID: LifeThread.OwedStop].self, forKey: .owedStops)
        queuedAsks = try? container.decodeIfPresent([LifeThread.QueuedAsk].self, forKey: .queuedAsks)
    }
}
