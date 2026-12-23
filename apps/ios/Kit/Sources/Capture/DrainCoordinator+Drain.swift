import CaptureTypes
import Foundation
import PendantProtocol
import SourceStore

/// A drain's own state, apart from the coordinator that runs it.
extension DrainCoordinator {
    enum Settled {
        /// `stored` is set when the page was new (not a verified re-send).
        case kept(UInt64, stored: (audioSeconds: Double, bytes: Int)?)
        case gap(UInt64, GapReason)
        case conflict(UInt64)
        /// Kept on the phone as an incident's evidence until the owner accepts it as a gap (`HeldReason`); it settles,
        /// so ACK passes it.
        case held(UInt64, HeldReason)
        /// The Pendant re-used this index with another device time: its flash restarted.
        case otherFlashLife(UInt64)
    }

    struct Drain {
        let id: UInt64
        /// The pendant's kind, which reads its pages and names its slot.
        let kind: DeviceKind
        /// Store bands for this download. Every other index here is the Pendant's own.
        var life: FlashLife
        var oldest: UInt64
        let newest: UInt64
        var progress: DrainProgress
        var queue: [StorageBuffer] = []
        var isPersisting = false
        var downloadPaused = false
        var downloadFinished = false
        var windowFailed = false
        var finishing = false
        /// End of the unbroken run from `oldest` that this drain itself got back as stored, verified duplicate, or a
        /// gap recorded from the device's own error envelope, or held with its bytes kept. Receipts from an earlier
        /// flash life can never authorize more than this, and a conflict ends the run.
        var settledThrough: UInt64?
        /// Settled indices above the run, waiting for the ones below them.
        var settledAhead: Set<UInt64> = []
        var acked: UInt64?
        /// Pages the Pendant pushed on its own after a drain, with the stream left open (`startTail`).
        var pushed = false
        /// The newest sign of the firmware's mode on the pages so far, applied once the drain has seen them all.
        var flashMode: Observed<Bool>?
        var settledSinceAck = 0
        /// Pages below this were durable when the drain began: they come again, but aren't progress.
        var firstUnsaved: UInt64 = 0

        mutating func markSettled(_ index: UInt64) {
            guard index >= oldest else { return }
            settledAhead.insert(index)
            var next = settledThrough.map { $0 + 1 } ?? oldest
            while settledAhead.remove(next) != nil {
                settledThrough = next
                next += 1
            }
        }
    }

    // MARK: Drain

    /// A status can arrive before the page the Pendant just sealed, so one more page behind is still in flight.
    static let sealedPageInFlight: Int64 = 1

    /// Something happened on the Pendant (a status push, a recording change, a live storage-session marker): fetch what
    /// the open stream has not brought. The page being written arrives by itself once sealed, so it doesn't count.
    /// Event-driven, so it works in background wakes where no timer runs, and cheap: no write when the stream is
    /// current.
    func catchUp(_ generation: UInt64) async {
        guard let current = session, current.generation == generation else { return }
        if current.tailing, let through = current.streamedThrough, streamIsCurrent(through: through) { return }
        await startCycle(generation)
    }

    /// Whether pages through `index` are all the Pendant's last status says it sealed, short of the one in flight.
    func streamIsCurrent(through index: UInt64) -> Bool {
        guard let newest = status.storage?.value.newestPage else { return false }
        return Int64(clamping: index) >= newest - 1 - Self.sealedPageInFlight
    }

    func startCycle(_ generation: UInt64) async {
        guard !isHeldForFirmwareUpdate, let current = session, current.generation == generation else { return }
        let awaitingCustody: Bool =
            if case .awaitingAck = current.omi.custodyState { true } else { false }
        guard current.drain == nil, !current.awaitingInfo, !awaitingCustody,
            !current.queries.contains(where: { $0.purpose == .drain })
        else {
            // Coalesced: the drain or query under way answers it, then one more look (`finish`).
            session?.catchUpPending = true
            return
        }
        // The clock must be synced on every (re)connect and cycle, or recording can't restart after a reset.
        let millis = Int64(max(0, now().timeIntervalSince1970 * 1000))
        // A trusted press since the last set says how far off the RTC is now, just before this set.
        let reading = current.clockOffsetMillis.map { millis + $0 }
        if await send(.setCurrentTime(unixMillis: UInt64(millis)), generation) != nil, current.kind.anchorsClock {
            session?.clockSet = (millis, reading)
            session?.clockOffsetMillis = nil
        }
        status.sync = .requestingStatus
        if current.life == nil { await identify(generation) } else { await query(.drain, generation) }
        // After the drain query is registered, so this await can't let a second cycle start.
        await transport.readBattery()
    }

    /// Asks which Pendant this is and which flash life it's in, once per connection, before its first drain.
    func identify(_ generation: UInt64) async {
        session?.awaitingInfo = true
        guard await send(.getDeviceInfo, generation) != nil else { return }
        let timeout = configuration.replyTimeout
        Task {
            try? await clock.sleep(for: timeout)
            await self.identityTimedOut(generation)
        }
    }

    func identityTimedOut(_ generation: UInt64) async {
        guard let current = session, current.generation == generation, current.awaitingInfo else { return }
        // Writes are silently dropped when another host holds the bond.
        guard current.hasReplied else { await apply(connection.handle(.unresponsive(current.peripheral))); return }
        // An Omi needs its ring numbers before any replay can be placed or acknowledged.
        if current.kind == .omi, (current.codec as? OmiCodec)?.ring == nil {
            session?.awaitingInfo = false
            status.sync = .failed(.noReply)
            await letGo(generation)
            return
        }
        await identified(nil, generation)
    }

    /// Without `DeviceInfo` the current life is kept; a re-used index still starts a new one.
    func identified(_ info: DeviceInfo?, _ generation: UInt64) async {
        guard session?.generation == generation, session?.awaitingInfo == true else { return }
        if let version = info?.firmwareVersion { status.firmwareRevision = version }
        let evidence: String? =
            if let explicit = info?.flashLifeEvidence {
                explicit
            } else if session?.kind == .omi {
                FlashLife.unnamedOmiEvidence
            } else {
                nil
            }
        let life: FlashLife
        do {
            if evidence == FlashLife.unnamedOmiEvidence, let ring = (session?.codec as? OmiCodec)?.ring {
                life = try await sink.unnamedOmiRing(deviceID: deviceID, read: ring.read, write: ring.write)
            } else {
                life = try await sink.flashLife(deviceID: deviceID, evidence: evidence)
            }
        } catch {
            guard session?.generation == generation else { return }
            session?.awaitingInfo = false
            status.sync = .failed(.storage(String(describing: error)))
            return
        }
        guard session?.generation == generation else { return }
        let ringID = (session?.codec as? OmiCodec)?.ring?.ringID
        session?.life = life
        session?.omi.ringID = ringID
        // On pre-custody Omi (no OMI_CAP_LIVE_PERSIST), subscribe to live audio immediately after INFO so connected
        // unsubscribed audio is not dropped while draining any offline SD backlog. Keep `awaitingInfo = true` across
        // the subscribe call so a subscribe failure falls back to resting only after the offline drain runs.
        if let current = session, canStartOmiPhonePersistedLive(current) {
            await startOmiPhonePersistedLiveIfReady(generation)
        }
        guard session?.generation == generation else { return }
        session?.awaitingInfo = false
        await query(.drain, generation)
    }

    func beginDrain(_ storage: StorageState, unsaved: UInt64, _ generation: UInt64) async {
        guard let current = session, current.generation == generation, let life = current.life else { return }
        // This reply is newer than any trigger before it.
        session?.catchUpPending = false
        guard current.drain == nil else {
            // A pushed page is being saved: look again once it is.
            session?.catchUpPending = true
            return
        }
        // With the stream open, the page being written arrives by itself once sealed.
        let pending: Int64 = current.tailing ? 1 : 0
        let saved =
            current.verified.map {
                $0.lowerBound <= storage.oldestPage && Int64($0.upperBound) >= storage.newestPage - pending
            } ?? false
        // A download that brings nothing new is skipped: always while the stream is open (pushed pages ACK as they
        // settle), and in observe mode, where nothing is ACKed, also when it is closed.
        if storage.backlogPages == 0 || (saved && (current.tailing || configuration.ackPolicy == .observe)) {
            if !sessionHoldsLink(current) {
                status.sync = .caughtUp(at: now())
                await letGo(generation)
                return
            }
            if current.kind == .omi {
                session?.omi.isOfflineDrainCaughtUp = true
                status.sync = .caughtUp(at: now())
                await negotiateOmiLiveIfReady(generation)
                if session?.catchUpPending == true {
                    session?.catchUpPending = false
                    await startCycle(generation)
                }
                return
            }
            if !current.tailing {
                // Open the stream for the pages the Pendant seals from now on.
                session?.tailing = true
                await send(.setDownloadMode(.download), generation)
            }
            // Nothing to read on flash: a NOT_RECORDING report waiting on its evidence is a plain pause.
            await applyRecording(.flash(nil), generation)
            status.sync = .caughtUp(at: now())
            return
        }
        drainCounter += 1
        session?.omi.isOfflineDrainCaughtUp = false
        var drain = Drain(
            id: drainCounter, kind: current.kind, life: life, oldest: storage.oldestPage,
            newest: UInt64(storage.newestPage),
            progress: DrainProgress(expected: unsaved, received: 0, settled: 0))
        drain.firstUnsaved = UInt64(storage.newestPage) + 1 - unsaved
        session?.drain = drain
        session?.tailing = false
        status.sync = .downloading(drain.progress)
        await send(.setDownloadMode(.download), generation)
        watchForIdleDownload(generation, drain.id)
    }

    static let queuedPagesHighWater = 64
    static let queuedPagesLowWater = 16

    func enqueue(_ page: StorageBuffer, _ generation: UInt64) async {
        if session?.generation == generation, session?.drain == nil { startTail(at: page) }
        // Pages with neither a drain nor an open stream are ignored; nothing was ACKed, so they come back next drain.
        guard
            let start = updateDrain(
                generation, nil,
                { drain -> Bool in
                    drain.queue.append(page)
                    drain.progress.received += 1
                    if page.index >= drain.newest, omiWindow == nil { drain.downloadFinished = true }
                    if !drain.pushed { status.sync = .downloading(drain.progress) }
                    let start = !drain.isPersisting
                    drain.isPersisting = true
                    return start
                })
        else { return }
        let through = max(session?.streamedThrough ?? page.index, page.index)
        session?.streamedThrough = through
        if let drain = session?.drain, !drain.downloadPaused, !drain.downloadFinished,
            drain.queue.count >= Self.queuedPagesHighWater
        {
            session?.drain?.downloadPaused = true
            await send(.setDownloadMode(.recordOnly), generation)
        }
        guard start, let id = session?.drain?.id else { return }
        // ponytail: handles are kept only for `waitForPersistence`; the last few are enough.
        persistTasks = persistTasks.suffix(15) + [Task { await self.persistLoop(generation, id) }]
    }

    /// A page the Pendant pushed by itself on the open stream gets a small drain of its own. It continues this
    /// connection's verified run (or starts at the Pendant's oldest page), so the usual fencing, gap and ACK rules
    /// hold: a run that doesn't reach it never ACKs it.
    func startTail(at page: StorageBuffer) {
        guard let current = session, current.tailing, let life = current.life,
            let oldest = current.verified?.lowerBound ?? status.storage?.value.oldestPage
        else { return }
        drainCounter += 1
        session?.omi.isOfflineDrainCaughtUp = false
        var drain = Drain(
            id: drainCounter, kind: current.kind, life: life, oldest: oldest, newest: page.index,
            progress: DrainProgress(expected: 1, received: 0, settled: 0))
        drain.pushed = true
        drain.settledThrough = current.verified?.upperBound
        drain.settledSinceAck = current.unackedTail
        session?.drain = drain
    }

    func persistLoop(_ generation: UInt64, _ id: UInt64) async {
        while case let (page, base, kind)? = updateDrain(
            generation, id,
            { drain -> (StorageBuffer, UInt64, DeviceKind)? in
                guard !drain.queue.isEmpty else { return nil }
                let page = drain.queue.removeFirst()
                return (page, drain.life.base(for: page.index), drain.kind)
            }) ?? nil
        {
            let settled: Settled
            var carriedInto: FlashLife?
            do {
                settled = try await settle(page, base: base, kind: kind)
                // A ring that freed what it sent can't send it again: the drain carries on into a new life.
                if case .otherFlashLife(let index) = settled, carriesDrainIntoNewLife(kind) {
                    carriedInto = try await sink.startNewFlashLife(
                        deviceID: deviceIDs(kind), reason: Self.reused(index))
                }
            } catch {
                guard updateDrain(generation, id, { _ in () }) != nil else { return }
                session?.drain = nil
                if omiWindow != nil { status.omiTransfer.interrupt(.storage) }
                let detail = String(describing: error)
                status.incidents.insert(.storageWriteFailed(detail))
                status.sync = .failed(.storage(detail))
                // Stop the stream while nothing can be saved; the next cycle opens it again.
                session?.tailing = false
                await send(.setDownloadMode(.recordOnly), generation)
                if session?.kind == .omi { await failOmiLive(generation) }
                await letGo(generation)
                return
            }
            // Fence: if the connection or drain changed while we awaited, this work may never ACK.
            guard let ackDue = updateDrain(generation, id, { record(settled, in: &$0) }) else { return }
            if case .otherFlashLife(let index) = settled {
                guard let carriedInto else { await startNewFlashLife(Self.reused(index), generation); return }
                carry(page, into: carriedInto, generation, id)
                continue
            }
            if ackDue, omiWindow == nil { await acknowledge(generation, id) }
            await resumeDownloadIfReady(generation)
        }
        let finished = updateDrain(generation, id) { drain -> Bool in
            drain.isPersisting = false
            return drain.downloadFinished
        }
        if finished == true {
            await finish(generation, id)
        } else if finished == false, omiWindow?.outcome != nil {
            await settleWindow(generation, id)
        }
    }

    /// Makes one page durable, records it as an explicit gap with the device's evidence, or holds it.
    func settle(_ page: StorageBuffer, base: UInt64, kind: DeviceKind) async throws -> Settled {
        let key = PageKey(deviceID: deviceIDs(kind), index: base + page.index)
        // The Pendant says the audio is gone. A page already stored stays kept: the Pendant re-sent one it had cleared
        // and can no longer read.
        if let error = page.error {
            let reason: GapReason = error == .readFailed ? .deviceReadFailed : .deviceCorrupt
            return try await sink.recordGap(key, reason: reason, evidence: page.raw)
                ? .gap(page.index, reason) : .kept(page.index, stored: nil)
        }
        // Audio we can't use yet is kept as its incident's evidence until the owner accepts it as a gap.
        func hold(_ reason: HeldReason) async throws -> Settled {
            try await sink.recordHeld(key, reason: reason, evidence: page.raw)
                ? .gap(page.index, reason.gap) : .held(page.index, reason)
        }
        let content: DecodedPage
        do {
            content = try kind.decodePage(page.raw)
        } catch {
            return try await hold(.undecodable(detail: String(describing: error)))
        }
        guard let timestamp = content.timestampMillis, let millis = Int64(exactly: timestamp) else {
            return try await hold(.undecodable(detail: "flash page has no timestamp"))
        }
        if content.encrypted { return try await hold(.encrypted) }
        let raw = RawPage(
            key: key, session: page.session, deviceTimeMillis: millis, payload: page.raw, receivedAt: now())
        switch try await sink.persist(raw) {
        case .stored:
            if kind.pushesPages, let observer = onLiveAudioPage {
                observer(
                    StoredAudioPage(
                        pageIndex: key.index, deviceTimeMillis: millis, packets: content.packets.map(\.data),
                        receivedAt: raw.receivedAt))
            }
            let seconds = Double(Int64(content.packets.count) * DeviceKind.packetMillis) / 1000
            return .kept(page.index, stored: (seconds, page.raw.count))
        case .duplicate: return .kept(page.index, stored: nil)
        case .conflict: return .conflict(page.index)
        case .indexReused: return .otherFlashLife(page.index)
        }
    }

    /// The Pendant's flash restarted (cleared or reset) without its identity saying so: it re-used an index with
    /// another device time, or an Omi's ring numbers fell below what the phone holds. Stop, then drain again into a new
    /// flash life, where no old receipt can match.
    func startNewFlashLife(_ reason: String, _ generation: UInt64) async {
        guard session?.generation == generation else { return }
        session?.drain = nil
        session?.verified = nil
        session?.streamedThrough = nil
        session?.tailing = false
        await send(.setDownloadMode(.recordOnly), generation)
        guard let life = try? await sink.startNewFlashLife(deviceID: deviceID, reason: reason) else {
            status.sync = .failed(.storage("could not start a new flash life"))
            if session?.kind == .omi { await failOmiLive(generation) }
            await letGo(generation)
            return
        }
        guard session?.generation == generation else { return }
        session?.life = life
        await startCycle(generation)
    }

    private static func reused(_ index: UInt64) -> String { "page \(index) came back with another device time" }

    /// Only an Omi whose firmware frees records on delivery (`OmiFirmware`): there the ring can't send a clashing
    /// record again. On custody firmware the ring keeps every record not ADVANCEd, so a clash starts a fresh drain into
    /// the new life, and a conflicting page earlier in the drain still stops the ACK.
    func carriesDrainIntoNewLife(_ kind: DeviceKind) -> Bool {
        kind.carriesDrainIntoNewLife && OmiFirmware.freesOnDelivery(status.firmwareRevision)
    }

    /// The clashing page and the rest of the queue go into `life` and the drain goes on. Its run starts again at that
    /// page, so no receipt of the old life vouches for the new one.
    func carry(_ page: StorageBuffer, into life: FlashLife, _ generation: UInt64, _ id: UInt64) {
        let carried: Void? = updateDrain(generation, id) { drain in
            drain.life = life
            drain.oldest = page.index
            drain.settledThrough = nil
            drain.settledAhead = []
            drain.settledSinceAck = 0
            drain.queue.insert(page, at: 0)
        }
        guard carried != nil else { return }
        session?.life = life
        session?.verified = nil
    }

    /// Returns whether a batched ACK is due.
    func record(_ settled: Settled, in drain: inout Drain) -> Bool {
        let index: UInt64
        var phase: DrainPhase?
        switch settled {
        case .kept(let kept, let stored):
            index = kept
            if let stored {
                measuredAudio = (measuredAudio.seconds + stored.audioSeconds, measuredAudio.pages + 1)
                status.saved.bytes += stored.bytes
                if drain.pushed { status.saved.pushed += 1 } else { status.saved.pulled += 1 }
            } else {
                status.saved.duplicates += 1
            }
            clearIncidents { if case .storageWriteFailed = $0 { true } else { false } }
        case .gap(let gap, let reason):
            index = gap
            phase = .gapRecorded(index: gap, reason: reason)
        case .conflict(let conflict):
            status.incidents.insert(.integrityConflict(index: conflict))
            return false
        case .held(let held, let reason):
            // Its bytes are the incident's evidence on the phone, so the Pendant may delete it; the card stays open.
            index = held
            switch reason {
            case .encrypted: status.incidents.insert(.encryptedAudio(index: held))
            case .undecodable: status.incidents.insert(.undecodablePage(index: held))
            }
        case .otherFlashLife:
            return false
        }
        drain.markSettled(index)
        if index >= drain.firstUnsaved {
            drain.progress.settled += 1
            if !drain.pushed { refreshBacklog(drain.progress) }
        }
        drain.settledSinceAck += 1
        if let phase {
            status.sync = phase
        } else if !drain.pushed {
            status.sync = drain.downloadFinished ? .persisting(drain.progress) : .downloading(drain.progress)
        }
        return drain.settledSinceAck >= configuration.ackBatchSize
    }

    /// A long catch-up's backlog shrinks as its pages settle, so what is left stays recent
    /// (`NotOnTheMac.backlogRecentFor`) and measured. At most every `backlogRefresh`, so screens don't wake per page;
    /// the drain's end recounts it from the Pendant's status.
    func refreshBacklog(_ progress: DrainProgress) {
        let at = now()
        guard let backlog = status.backlog, at.timeIntervalSince(backlog.at) >= Self.backlogRefresh else { return }
        let left = progress.expected - min(progress.settled, progress.expected)
        status.backlog = Observed(
            Backlog(
                pages: left, estimatedDuration: secondsPerPage.map { .seconds($0 * Double(left)) },
                savedPage: backlog.value.savedPage),
            at: at)
    }

    static let backlogRefresh: TimeInterval = 10

    /// Earlier custody ACKs settle before INFO; new ACKs stay held through INFO/READ to keep its cursor valid.
    internal func resumeDownloadIfReady(_ generation: UInt64) async {
        guard let current = session, current.generation == generation,
            let drain = current.drain, drain.downloadPaused,
            drain.queue.count <= Self.queuedPagesLowWater, current.acksInFlight.isEmpty,
            !current.queries.contains(where: { $0.purpose == .resumeDownload })
        else { return }
        await query(.resumeDownload, generation)
    }

    /// Sends `DeleteFlashPage` for the most the sink authorizes, capped by this drain's own evidence.
    func acknowledge(_ generation: UInt64, _ id: UInt64) async {
        guard session?.queries.contains(where: { $0.purpose == .resumeDownload }) == false,
            let drain = updateDrain(
                generation, id,
                { drain -> Drain in
                    drain.settledSinceAck = 0
                    return drain
                })
        else { return }
        // Observe mode never sends DeleteFlashPage.
        guard configuration.ackPolicy == .acknowledge, let through = drain.settledThrough else { return }
        let slot = deviceIDs(drain.kind)
        let authorized = try? await drain.life.contiguousRun(from: drain.oldest, through: through) { [sink] index in
            try await sink.ackableIndex(deviceID: slot, startingAt: index)
        }
        // Fence: the answer belongs to this drain only if it is still the live one.
        guard session?.queries.contains(where: { $0.purpose == .resumeDownload }) == false,
            let current = updateDrain(generation, id, { $0 }), current.life == drain.life, let authorized,
            let settled = current.settledThrough
        else { return }
        let target = min(authorized.device, settled)
        guard target >= current.oldest, current.acked.map({ target > $0 }) ?? true else { return }
        status.sync = .acking(throughIndex: target)
        guard let requestID = await send(.acknowledge(throughIndex: target), generation) else { return }
        guard updateDrain(generation, id, { $0.acked = target }) != nil else { return }
        guard session?.codec.awaitsAcknowledgeReply == true else {
            status.lastAcknowledgedIndex = target
            return
        }
        let timeout = configuration.replyTimeout
        Task {
            try? await clock.sleep(for: timeout)
            await self.acknowledgeTimedOut(requestID, generation)
        }
    }

    /// An ACK never answered freed nothing as far as the phone knows; a ring that never answers must not keep the link.
    func acknowledgeTimedOut(_ requestID: Int64, _ generation: UInt64) async {
        guard let current = session, current.generation == generation,
            session?.acksInFlight.removeValue(forKey: requestID) != nil
        else { return }
        if current.kind == .omi, current.codec.awaitsAcknowledgeReply {
            // An unresolved ADVANCE_ID timeout can desync OmiCodec's FIFO; reconnect cleanly before any custody enable.
            session?.omi.hadAdvanceTimeout = true
            session?.omi.custodyState = .failed
            status.isOmiLive = false
            await apply(connection.handle(.stalled(current.peripheral)))
            return
        }
        await letGoIfWaiting(generation)
        await resumeDownloadIfReady(generation)
    }

    func letGoIfWaiting(_ generation: UInt64) async {
        guard let current = session, current.generation == generation, current.isLetGoWaiting,
            current.acksInFlight.isEmpty
        else { return }
        session?.isLetGoWaiting = false
        await letGo(generation)
    }

    func finish(_ generation: UInt64, _ id: UInt64) async {
        guard
            let drain = updateDrain(
                generation, id,
                { drain -> Drain? in
                    guard !drain.finishing else { return nil }
                    drain.finishing = true
                    return drain
                }) ?? nil
        else { return }
        // Only a pendant that pushes pages keeps its download stream open (`Session.tailing`); Omi triggers fresh INFO
        // drains via `LIVE_MARK` and never sets `tailing`.
        if session?.kind.pushesPages == true { session?.tailing = true }
        if !drain.pushed, !drain.windowFailed { await acknowledge(generation, id) }
        let savedThrough = await savedRun(in: drain.life, from: drain.oldest)
        guard
            let (settled, flashMode, sinceAck) = updateDrain(
                generation, id,
                { drain -> (UInt64?, Observed<Bool>?, Int)? in
                    // A page arrived while this awaited: its persist loop finishes the drain again.
                    guard !drain.isPersisting else {
                        drain.finishing = false
                        return nil
                    }
                    return (drain.settledThrough, drain.flashMode, drain.settledSinceAck)
                }) ?? nil
        else { return }
        session?.drain = nil
        if var codec = session?.codec as? OmiCodec {
            codec.resetWindow()
            session?.codec = codec
        }
        session?.unackedTail = sinceAck
        // One pushed page saying nothing about the mode is not the whole flash saying nothing.
        if flashMode != nil || !drain.pushed { await applyRecording(.flash(flashMode), generation) }
        session?.verified = settled.map { drain.oldest...$0 }
        // The last status, recounted at its own instant: one the Pendant pushes as a page seals comes before that
        // page, so only now does its backlog shrink to the page being written (`FactsBuilder.savedThrough`). A status
        // newer than `savedThrough` only counts more pages unsaved.
        if let storage = status.storage {
            updateBacklog(storage.value, savedThrough: savedThrough, at: storage.at)
        }
        if drain.windowFailed, let settled, settled >= drain.newest {
            session?.omi.isOfflineDrainCaughtUp = false
            status.sync = .failed(.noReply)
        } else if let settled, settled >= drain.newest {
            // A pushed page is caught up only with the Pendant's newest: after a download that ended early, the
            // older pages still streaming arrive this way too.
            if !drain.pushed || streamIsCurrent(through: settled) {
                session?.omi.isOfflineDrainCaughtUp = true
                status.sync = .caughtUp(at: now())
            }
        } else {
            // A page never delivered stalls the ACK; it is never skipped.
            session?.omi.isOfflineDrainCaughtUp = false
            status.sync = .failed(.incomplete(missingFrom: settled.map { $0 + 1 } ?? drain.oldest))
        }
        if !drain.pushed, let current = session, !sessionHoldsLink(current) { await letGo(generation); return }
        if session?.kind == .omi {
            if session?.catchUpPending == true {
                session?.catchUpPending = false
                if case .live(.phonePersisted) = session?.omi.custodyState,
                    session?.omi.isOfflineDrainCaughtUp == true
                {
                    await flushPhonePersistedLive(generation)
                } else {
                    await startCycle(generation)
                }
            } else {
                await negotiateOmiLiveIfReady(generation)
            }
            return
        }
        if session?.catchUpPending == true {
            session?.catchUpPending = false
            await catchUp(generation)
        }
    }

    /// An Omi before 3.0.24 drops its audio while a phone is connected (`sessionHoldsLink`): once a drain settles,
    /// let go until the next sync connects again. Not before its ACKs are answered: custody firmware drops queued
    /// commands on disconnect, so a write that went through has freed nothing yet.
    func letGo(_ generation: UInt64) async {
        guard let current = session, current.generation == generation, !sessionHoldsLink(current) else { return }
        guard current.acksInFlight.isEmpty else {
            session?.isLetGoWaiting = true
            return
        }
        await apply(connection.handle(.release(current.peripheral)))
    }

    func watchForIdleDownload(_ generation: UInt64, _ id: UInt64) {
        let idle = configuration.pageIdleTimeout
        Task {
            var received: UInt64 = 0
            while true {
                try? await clock.sleep(for: idle)
                guard let drain = updateDrain(generation, id, { $0 }) else { return }
                if drain.downloadFinished, omiWindow == nil { return }
                // Persistence deliberately paused delivery; restart the idle observation after it resumes.
                if drain.downloadPaused || omiWindow?.outcome != nil {
                    received = drain.progress.received
                    continue
                }
                // A page came since the last look: the download is still going.
                guard drain.progress.received == received else {
                    received = drain.progress.received
                    continue
                }
                if omiWindow != nil {
                    status.omiTransfer.interrupt(.idle)
                    session?.drain?.windowFailed = true
                }
                _ = updateDrain(generation, id) { $0.downloadFinished = true }
                if !drain.isPersisting { await finish(generation, id) }
                return
            }
        }
    }

    /// Mutates the live drain only if `generation` (and `id`, when given) still match. `nil` means fenced off.
    func updateDrain<T>(_ generation: UInt64, _ id: UInt64?, _ body: (inout Drain) -> T) -> T? {
        guard session?.generation == generation, var drain = session?.drain, id == nil || drain.id == id else {
            return nil
        }
        let result = body(&drain)
        session?.drain = drain
        return result
    }
}
