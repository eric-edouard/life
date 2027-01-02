import BackgroundWork
import CaptureTypes
import Foundation
import PendantProtocol
import SourceStore
import Synchronization
import Timeline

extension DrainCoordinator {
    // MARK: Commands and status

    /// Encodes before the first await so request ids are registered before any reply can arrive.
    @discardableResult
    func send(_ command: PendantCommand, _ generation: UInt64, purpose: StatusPurpose? = nil) async
        -> Int64?
    {
        guard !isHeldForFirmwareUpdate, var current = session, current.generation == generation,
            current.isFirmwareChecked,
            let (writes, requestID) = current.codec.encode(command)
        else { return nil }
        if let purpose { current.queries.append((requestID, purpose)) }
        if case .acknowledge(let target) = command, current.codec.awaitsAcknowledgeReply {
            current.acksInFlight[requestID] = target
        }
        session = current
        if case .setDownloadMode(.download) = command, omiWindow != nil { status.omiTransfer.reads += 1 }
        writesInFlight += 1
        defer { writesInFlight -= 1 }
        do {
            for (target, bytes) in writes { try await transport.write(bytes, to: target) }
            return requestID
        } catch .insufficientAuthentication {
            await apply(connection.handle(.pairingRequired(current.peripheral)))
        } catch {
            // Delivery failed; the disconnect event that follows ends the session.
        }
        return nil
    }

    /// The firmware gate: an Omi older than `OmiFirmware.oldestSpoken` never answers INFO, so it is never drained:
    /// nothing is sent to it until this connection read a revision Life speaks. The revision arrives apart from
    /// `.ready`, so it waits `replyTimeout` at most, and unknown then is too old (fails closed). Too old lets go of the
    /// link without reconnecting (`.busyElsewhere`) until the owner's Try again.
    func checkFirmware(_ generation: UInt64) async {
        if let linkRevision { await admit(linkRevision, generation); return }
        let timeout = configuration.replyTimeout
        Task {
            try? await clock.sleep(for: timeout)
            await self.firmwareTimedOut(generation)
        }
    }

    private func firmwareTimedOut(_ generation: UInt64) async {
        guard let current = session, current.generation == generation, !current.isFirmwareChecked else { return }
        await admit(nil, generation)
    }

    func admit(_ revision: String?, _ generation: UInt64) async {
        guard let current = session, current.generation == generation, !current.isFirmwareChecked else { return }
        guard !OmiFirmware.isTooOld(revision) else {
            // What the screen names: this link's revision, or none read.
            status.firmwareRevision = revision
            // Its battery first, when it has a revision an update may take: the update's card needs it, and nothing
            // else reads it on a link the gate lets go of. Bounded: no read lets go all the same.
            guard revision != nil, !linkHasBatteryLevel else { await letGoTooOld(generation); return }
            session?.isLetGoAwaitingBattery = true
            await transport.readBattery()
            let wait = Self.batteryWaitBeforeLetGo
            Task {
                do { try await clock.sleep(for: wait) } catch { return }
                await self.letGoTooOld(generation)
            }
            return
        }
        session?.isFirmwareChecked = true
        // At setup the first sync is held. Fetch the battery directly so Update now can become available.
        if isHeldForFirmwareUpdate, !linkHasBatteryLevel { await transport.readBattery() }
        guard session?.generation == generation else { return }
        if OmiFirmware.is3021Firmware(revision) {
            var codec = OmiCodec()
            codec.omi3021ReadWindows = true
            session?.codec = codec
        }
        watchHandshake(generation)
        await startCycle(generation)
    }

    /// The firmware gate lets go of this link until the owner's Try again (`.busyElsewhere`).
    func letGoTooOld(_ generation: UInt64) async {
        guard let current = session, current.generation == generation, !current.isFirmwareChecked else { return }
        await apply(connection.handle(.firmwareTooOld(current.peripheral)))
    }

    /// Omi 3.0.21 can wait five seconds for storage to remount before answering INFO. Give it the
    /// full reply window. Silence alone does not identify another host.
    func watchHandshake(_ generation: UInt64) {
        let isSlow = session?.kind.traits.isSlowToAnswer == true
        let timeout = isSlow ? configuration.replyTimeout : configuration.handshakeTimeout
        Task {
            try? await clock.sleep(for: timeout)
            await self.handshakeTimedOut(generation)
        }
    }

    /// On 20 Oct the link stayed up for 10 h while the app handled none of the Pendant's messages and sent it nothing:
    /// the run loop was parked on an await that never returned, which one is unknown. Dropping the link frees a parked
    /// write (the transport resets on disconnect) and stops the transport buffering notifications; a loop parked
    /// elsewhere reconnects when it returns. Either way the reconnect drains from the oldest unacked page. Timers run whenever iOS resumes the app, which the Pendant's messages do every few minutes.
    func watchStall(_ generation: UInt64) {
        Task {
            while let wait = await self.untilStall(generation) { try? await clock.sleep(for: wait) }
        }
    }

    /// How long until this connection would stall, or `nil` once it is gone or has stalled.
    private func untilStall(_ generation: UInt64) async -> Duration? {
        guard let current = session, current.generation == generation else { return nil }
        let silent = now().timeIntervalSince(status.lastContact ?? .distantPast)
        let timeout = TimeInterval(configuration.stallTimeout.components.seconds)
        guard silent >= timeout else { return .seconds(timeout - silent) }
        let parkedIn = handling.map { String(String(describing: $0).prefix(40)) }
        status.lastStall = Observed(
            Stall(silentSeconds: Int(silent), parkedIn: parkedIn, writesInFlight: writesInFlight), at: now())
        await apply(connection.handle(.stalled(current.peripheral)))
        return nil
    }

    private func handshakeTimedOut(_ generation: UInt64) async {
        guard !isHeldForFirmwareUpdate, let current = session, current.generation == generation, !current.hasReplied
        else { return }
        await apply(connection.handle(.unresponsive(current.peripheral)))
    }

    /// Fetches status shortly after a live short press so a quiet/VAD-paused pendant still advances `storage.at`
    /// past `savedMarginMillis` without waiting for a foreground cycle.
    func schedulePressFollowUp(_ generation: UInt64) {
        Task {
            for delay in [Duration.milliseconds(1_800), Duration.milliseconds(1_600)] {
                guard (try? await clock.sleep(for: delay)) != nil else { return }
                guard let current = session, current.generation == generation else { return }
                if current.kind == .omi {
                    if case .live(.phonePersisted) = current.omi.custodyState,
                        current.drain == nil, current.omi.isOfflineDrainCaughtUp
                    {
                        await flushPhonePersistedLive(generation)
                    } else {
                        await startCycle(generation)
                    }
                } else {
                    await refreshStatus()
                    await catchUp(generation)
                }
            }
        }
    }

    /// Asks the Limitless Pendant one numbered status query right at a short press to prove silence,
    /// returning the page currently being written (`life.base + storage.newestPage`) only when the numbered reply
    /// says `NOT_RECORDING`. Never overlaps another open status query or disturbs an active drain.
    public func checkPressSilence() async -> UInt64? {
        guard !isHeldForFirmwareUpdate, let current = session,
            current.kind == .limitless, current.hasReplied, current.queries.isEmpty,
            current.drain == nil, current.life != nil, current.pressCheck == nil
        else { return nil }
        let generation = current.generation
        session?.pressCheck = .sending
        guard let requestID = await send(.getDeviceStatus, generation, purpose: .pressCheck) else {
            if session?.generation == generation { resolvePressCheck(nil) }
            return nil
        }
        guard session?.generation == generation else { return nil }
        if case .resolved(let page) = session?.pressCheck {
            session?.pressCheck = nil
            return page
        }
        expireQuery(requestID, generation, after: min(configuration.replyTimeout, .seconds(2)))
        return await withCheckedContinuation { continuation in
            guard session?.generation == generation else {
                continuation.resume(returning: nil)
                return
            }
            if case .resolved(let page) = session?.pressCheck {
                session?.pressCheck = nil
                continuation.resume(returning: page)
            } else {
                session?.pressCheck = .suspended(requestID: requestID, continuation: continuation)
            }
        }
    }

    func resolvePressCheck(_ writingPage: UInt64?) {
        guard let current = session?.pressCheck else { return }
        switch current {
        case .sending:
            session?.pressCheck = .resolved(writingPage)
        case .resolved:
            break
        case .suspended(_, let continuation):
            session?.pressCheck = nil
            continuation.resume(returning: writingPage)
        }
    }

    func query(_ purpose: StatusPurpose, _ generation: UInt64) async {
        guard let requestID = await send(.getDeviceStatus, generation, purpose: purpose) else { return }
        expireQuery(requestID, generation, after: configuration.replyTimeout)
    }

    private func expireQuery(_ requestID: Int64, _ generation: UInt64, after timeout: Duration) {
        Task {
            try? await clock.sleep(for: timeout)
            await self.queryTimedOut(requestID, generation)
        }
    }

    private func queryTimedOut(_ requestID: Int64, _ generation: UInt64) async {
        guard let current = session, current.generation == generation,
            let index = current.queries.firstIndex(where: { $0.id == requestID })
        else { return }
        let purpose = current.queries[index].purpose
        session?.queries.remove(at: index)
        switch purpose {
        case .drain where !current.hasReplied:
            // Writes are silently dropped when another host holds the bond.
            await apply(connection.handle(.unresponsive(current.peripheral)))
        case .drain:
            // The next Pendant event or foreground cycle tries again.
            status.sync = .failed(.noReply)
            await letGo(generation)
        case .resumeDownload:
            status.sync = .failed(.noReply)
            // On a persistent Omi link, clear the wedged paused drain so the next LIVE_MARK or cycle starts a fresh
            // INFO -> READ instead of staying paused forever while live notifications refresh lastContact.
            if current.kind == .omi, sessionHoldsLink(current) {
                session?.drain = nil
            }
        case .confirmRecording, .refresh:
            break
        case .pressCheck:
            resolvePressCheck(nil)
        }
    }

    func statusReceived(_ deviceStatus: DeviceStatus, requestID: Int64?, _ generation: UInt64) async {
        let at = now()
        if let battery = deviceStatus.battery { updateBattery(battery) }
        // Match our query by request id; an unnumbered reply takes the oldest non-pressCheck open query.
        // A press silence check requires a numbered reply so unsolicited pushes never satisfy it.
        var purpose: StatusPurpose?
        if let queries = session?.queries,
            let index = requestID.map({ id in queries.firstIndex { $0.id == id } })
                ?? queries.firstIndex(where: { $0.purpose != .pressCheck })
        {
            purpose = queries[index].purpose
            session?.queries.remove(at: index)
        }
        if purpose == .pressCheck {
            let writingPage: UInt64? =
                if deviceStatus.recording?.state == .notRecording, let storage = deviceStatus.storage,
                    storage.newestPage >= 0, let base = session?.life?.base
                {
                    base + UInt64(storage.newestPage)
                } else {
                    nil
                }
            resolvePressCheck(writingPage)
        }
        // Encode READ before any storage await: persistence may advance the ring while status is being read.
        if purpose == .resumeDownload, deviceStatus.storage != nil,
            session?.generation == generation, session?.drain?.downloadPaused == true
        {
            session?.drain?.downloadPaused = false
            await send(.setDownloadMode(.download), generation)
        }
        if let observed = deviceStatus.recording {
            let event = RecordingEvent.telemetry(observed.state, at: at, answersControl: purpose == .confirmRecording)
            await applyRecording(event, generation)
        }
        // The Pendant may take a moment to apply a pause or resume: ask again until it reports it or the deadline.
        if purpose == .confirmRecording, recording.pendingIntent != nil { pollConfirmation(generation) }
        guard let storage = deviceStatus.storage else {
            if purpose == .drain { status.sync = .failed(.noReply) } else { await catchUp(generation) }
            return
        }
        status.storage = Observed(storage, at: at)
        sound.observe(storage, now: at)
        status.soundActivity = sound.activity
        guard var life = session?.life, let kind = session?.kind else { return }
        // On a persistent custody Omi link, a ring cleared while connected reports a new `ring_id` on the next INFO.
        if purpose == .drain, kind == .omi, let ringID = (session?.codec as? OmiCodec)?.ring?.ringID,
            let previous = session?.omi.ringID, ringID != previous
        {
            do {
                let newLife = try await sink.flashLife(
                    deviceID: deviceID, evidence: DeviceInfo(omiRingID: ringID).flashLifeEvidence)
                if session?.generation == generation {
                    session?.omi.ringID = ringID
                    session?.life = newLife
                    session?.verified = nil
                    session?.streamedThrough = nil
                    life = newLife
                }
            } catch {
                event("omi.ring_life_failed", ["error": String(describing: error)])
            }
        }
        let base = life.base
        // A ring's numbers never fall: a write number at or below the newest this life holds is a new ring, so its
        // records get a flash life of their own before any is read.
        if purpose == .drain, kind.restartsNumbersWhenCleared,
            let newest = (try? await sink.newestIndex(deviceID: deviceID, in: life)),
            storage.newestPage + 1 <= Int64(newest - base)
        {
            let write = storage.newestPage + 1
            await startNewFlashLife("the ring’s write number \(write) is below what the phone holds", generation)
            return
        }
        if purpose == .drain, let set = session?.clockSet {
            session?.clockSet = nil
            await recordClockSync(set, after: storage, base: base)
        }
        let savedThrough = await savedRun(in: life, from: storage.oldestPage)
        guard session?.generation == generation, session?.life == life else { return }
        let unsaved = updateBacklog(storage, savedThrough: savedThrough, at: at)
        // Any other status (a push after a state change, a refresh, a confirmation) is a Pendant event.
        if purpose == .resumeDownload { return }
        if purpose == .drain {
            await beginDrain(storage, unsaved: unsaved, generation)
        } else {
            await catchUp(generation)
        }
    }

    /// A page is stamped when it opens and `newestPage` is the one being written at the set, so `newestPage + 1` is the
    /// first page the new clock stamped: the sync's anchor (verified on the owner's Pendant). The epoch it closes is corrected only when a trusted press
    /// measured the RTC before the set; otherwise it stays uncorrected. A failed write only costs drift correction.
    private func recordClockSync(
        _ set: (phoneMillis: Int64, deviceMillisBeforeSet: Int64?), after storage: StorageState, base: UInt64
    )
        async
    {
        let first = base + max(storage.oldestPage, UInt64(max(storage.newestPage + 1, 0)))
        try? await sink.recordClockSync(
            ClockSync(
                firstPageIndex: first, phoneMillis: set.phoneMillis, deviceMillisBeforeSet: set.deviceMillisBeforeSet),
            deviceID: deviceID)
    }

    /// Every page counts, in a drain or not: a replayed one is too old to change the sound line. Its sign of the
    /// firmware's mode waits for the end of the drain, so a replay's history never flips recording on and off; a live
    /// page outside a drain applies at once.
    func observe(_ page: StorageBuffer, _ generation: UInt64) async {
        // ponytail: a second decode of each page; fold into `settle` if replays show up in profiles.
        guard page.error == nil, let data = page.flashPage, let flash = try? FlashPage(decoding: data) else { return }
        let at = now()
        sound.observe(flash, index: page.index, now: at)
        status.soundActivity = sound.activity
        if flash.hasLiveSessionMarker(now: at) { await catchUp(generation) }
        guard let mode = flash.recordingMode else { return }
        let inDrain: Void? = updateDrain(generation, nil) { drain in
            if drain.flashMode.map({ !(mode.at < $0.at) }) ?? true { drain.flashMode = mode }
        }
        if inDrain == nil, abs(at.timeIntervalSince(mode.at)) <= SoundEvidence.liveWindow {
            await applyRecording(.flash(mode), generation)
        }
    }

    /// The level comes from the standard 0x2A19 characteristic when it answered on this connection (the research
    /// prefers it); otherwise from `soc` here. ponytail: `soc` as a 0–100 percentage is UNVERIFIED on hardware, so
    /// anything outside that range is ignored.
    func updateBattery(_ battery: BatteryStatus) {
        if !linkHasBatteryLevel, let soc = battery.stateOfCharge,
            Self.batteryStateOfChargeRange.contains(soc)
        {
            status.batteryPercent = Observed(Int(soc), at: now())
            status.batteryReadOnLink = status.linksUp
        }
        guard let state = battery.chargeState else { return }
        status.charging = Observed(battery.isCharging == true ? .charging : .unverified(state), at: now())
    }

    func savedRun(in life: FlashLife, from oldest: UInt64) async -> (device: UInt64, stored: UInt64)? {
        let slot = deviceID
        return try? await life.contiguousRun(from: oldest, through: (1 << 40) - 1) { [sink] index in
            try await sink.savedIndex(deviceID: slot, startingAt: index)
        }
    }

    /// Returns the unsaved pages: the newest ones, past the run the phone has (`PageSink.savedIndex`: held pages
    /// count as saved).
    @discardableResult
    func updateBacklog(_ storage: StorageState, savedThrough stored: (device: UInt64, stored: UInt64)?, at: Date)
        -> UInt64
    {
        let beforeOldest = Int64(storage.oldestPage) - 1
        let savedThrough = max(stored.map { Int64(clamping: $0.device) } ?? beforeOldest, beforeOldest)
        let unsaved = UInt64(max(0, storage.newestPage - savedThrough))
        status.backlog = Observed(
            Backlog(
                pages: unsaved, estimatedDuration: secondsPerPage.map { .seconds($0 * Double(unsaved)) },
                savedPage: stored?.stored),
            at: at)
        return unsaved
    }

    /// The audio a page holds on average, from the pages measured so far; `nil` before the first.
    var secondsPerPage: Double? {
        measuredAudio.pages > 0 ? measuredAudio.seconds / Double(measuredAudio.pages) : nil
    }

    // MARK: Recording control

    func requestRecording(_ intent: RecordingIntent) async {
        guard let generation = session?.generation else { return }
        await applyRecording(.requested(intent, at: now()), generation)
    }

    func applyRecording(_ event: RecordingEvent, _ generation: UInt64) async {
        let effects = recording.handle(event)
        applyRecordingState(effects)
        for effect in effects {
            switch effect {
            case .send(let command):
                let requestID = await send(command, generation)
                session?.controlRequest = requestID
            case .confirmByStatusQuery:
                let request = recording.state
                await query(.confirmRecording, generation)
                let timeout = configuration.replyTimeout
                Task {
                    try? await clock.sleep(for: timeout)
                    self.confirmationDeadline(for: request, generation)
                }
            case .refreshStatus:
                await query(.refresh, generation)
            case .confirmed(let kind, let at):
                // A failed write only costs a split; capture goes on.
                let change = RecordingChange(kind, at: CaptureInstant(millis: Int64(at.timeIntervalSince1970 * 1000)))
                try? await sink.recordRecordingChange(change, deviceID: deviceID)
            case .alertUnexpectedStop:
                break
            }
        }
    }

    /// Fails only the request it was set for; a newer request has its own deadline.
    private func confirmationDeadline(for request: RecordingState, _ generation: UInt64) {
        guard session?.generation == generation, recording.state == request else { return }
        applyRecordingState(recording.handle(.confirmationTimedOut(at: now())))
    }

    private func pollConfirmation(_ generation: UInt64) {
        let interval = configuration.confirmationPollInterval
        Task {
            try? await clock.sleep(for: interval)
            await self.confirmationPollDue(generation)
        }
    }

    private func confirmationPollDue(_ generation: UInt64) async {
        guard session?.generation == generation, recording.pendingIntent != nil else { return }
        await query(.confirmRecording, generation)
    }

    func applyRecordingState(_ effects: [RecordingEffect]) {
        status.recording = recording.state
        status.lastKnownRecording = recording.lastObserved
        let persisted = recording.persistedMode
        if persisted != lastPersistedRecordingMode {
            lastPersistedRecordingMode = persisted
            onRecordingModeChange?(persisted)
        }
        if effects.contains(.alertUnexpectedStop) { status.incidents.insert(.recordingStoppedUnexpectedly) }
        // The alert is the failed request itself (`RecordingControl` keeps it until the owner is served or acts again).
        if case .failed(let failure, _) = recording.state {
            status.incidents.insert(.recordingControlFailed(failure))
        } else {
            clearIncidents { if case .recordingControlFailed = $0 { true } else { false } }
        }
        if case .recording = recording.state {
            clearIncidents { if case .recordingStoppedUnexpectedly = $0 { true } else { false } }
        }
    }

    func clearIncidents(where matches: (CaptureIncident) -> Bool) {
        status.incidents = status.incidents.filter { !matches($0) }
    }

    /// The source store has no page waiting on the owner (`SourceStore.hasPagesWaitingOnOwner`): the ones drains met
    /// were resolved.
    public func clearPageIncidents() {
        clearIncidents(where: \.holdsPages)
    }
}

extension FlashPage {
    /// A storage-session marker the sound detector wrote within `SoundEvidence.liveWindow` of now: a live state
    /// change, not history from a replay.
    fileprivate func hasLiveSessionMarker(now: Date) -> Bool {
        guard let opened = timestampMillis, opened > ClockModel.earliestPlausibleMillis else { return false }
        return chunks.contains { chunk in
            guard let storage = chunk.storage, storage.didStartSession || storage.didStopSession else { return false }
            let at = Date(timeIntervalSince1970: (Double(opened) + Double(max(chunk.timeOffsetMillis ?? 0, 0))) / 1000)
            return abs(now.timeIntervalSince(at)) <= SoundEvidence.liveWindow
        }
    }
}
