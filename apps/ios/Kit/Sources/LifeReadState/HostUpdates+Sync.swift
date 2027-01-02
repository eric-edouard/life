import Foundation
import LifeTransport
import LifeWire
import Observation

extension HostUpdates {
    public func follow(_ life: PairedLife, exchange: Exchange) async {
        var first = true
        while !Task.isCancelled && !sending {
            var delay = await refresh(life, exchange: exchange)
            // The first GET can start a five-second background check on the computer.
            if first, phone?.isKnown == true, phone?.pilotBuild == nil { delay = min(delay, 6) }
            first = false
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
        }
    }

    private func loadPersisted(for life: PairedLife) {
        if let data = defaults.data(forKey: platformKey) {
            do {
                let known: Known = try JSONDecoder().decode(Known.self, from: data)
                if known.origin == life.origin, known.client == life.clientID { platform = known.platform }
            } catch {
                defaults.removeObject(forKey: platformKey)
            }
        }
        if let data = defaults.data(forKey: key) {
            do {
                let saved: Attempt = try JSONDecoder().decode(Attempt.self, from: data)
                if saved.origin == life.origin, saved.client == life.clientID {
                    attempt = saved
                }
            } catch {
                clearAttempt()
            }
        }
        if let data = defaults.data(forKey: handoffKey) {
            do {
                let saved: PhoneHandoff = try JSONDecoder().decode(PhoneHandoff.self, from: data)
                if saved.origin == life.origin, saved.client == life.clientID {
                    handoff = saved
                }
            } catch {
                clearHandoff()
            }
        }
        if let data = defaults.data(forKey: lostSinceKey) {
            do {
                let saved: PersistedSilence = try JSONDecoder().decode(PersistedSilence.self, from: data)
                if saved.origin == life.origin, saved.client == life.clientID {
                    lostSince = saved.since
                }
            } catch {
                clearLostSince()
            }
        }
        if let data = defaults.data(forKey: acknowledgedFailureDefaultsKey) {
            do {
                let saved: PersistedAcknowledgement = try JSONDecoder().decode(
                    PersistedAcknowledgement.self, from: data)
                if saved.origin == life.origin, saved.client == life.clientID {
                    acknowledgedFailureKey = saved.failureKey
                }
            } catch {
                acknowledgedFailureKey = nil
                defaults.removeObject(forKey: acknowledgedFailureDefaultsKey)
            }
        }
    }

    private func isAttemptExpired(_ attempt: Attempt, at now: Date) -> Bool {
        let elapsed = now.timeIntervalSince(attempt.began)
        return elapsed < 0 || elapsed >= 600
    }

    @discardableResult
    public func refresh(_ life: PairedLife, at now: Date = Date(), exchange: Exchange) async -> Int {
        guard !Task.isCancelled, !sending else { return 60 }
        if pairing != life {
            if pairing != nil { reset() }
            pairing = life
            loadPersisted(for: life)
        }
        let began = revision
        readSeq += 1
        let seq = readSeq
        let reply = await send(nil, to: life.target, via: exchange)
        guard !Task.isCancelled, began == revision, pairing == life, seq > appliedSeq else { return 60 }
        appliedSeq = seq
        switch reply {
        case .status(_, let check, let hostMovingSince), .inactive(let check, let hostMovingSince):
            phone = check
            onHostMovingStatus?(life, hostMovingSince)
        default: phone = nil
        }
        switch reply {
        case .status(let fresh, _, _):
            hasLoaded = true
            lastContactAt = now
            clearLostSince()
            silentFor = nil
            notice = nil
            showSuccess = fresh.phase == .updated && attempt?.version == fresh.current
            if showSuccess {
                completedCapsuleVersion = fresh.current
                if attempt?.coordinatedTwoDevice == true {
                    completedWasCoordinated = true
                }
            }
            let priorCheckedAt = status?.lastCheckedAt
            let priorOffer = status?.offer
            status = fresh
            keepPlatform(fresh.platform, of: life)
            let freshIsRunning = [.downloading, .waiting, .installing, .checking].contains(fresh.phase)
            if fresh.phase == .updated || fresh.deferred == true || freshIsRunning {
                onOfferCleared?()
            }
            if manualCheckState == .unconfirmed,
                (fresh.lastCheckedAt != nil && fresh.lastCheckedAt != priorCheckedAt) || fresh.offer != priorOffer
            {
                manualCheckState = .idle
            }
            if let later {
                let answerable = fresh.offer ?? fresh.recoveryOffer
                if fresh.deferred != true, answerable == later.offer, now < later.until {
                    notice = "Saving your choice…"
                    return 5
                }
                self.later = nil
            }
            if var currentAttempt = attempt {
                let matches =
                    fresh.target == currentAttempt.version
                    || (fresh.attemptId != nil && fresh.attemptId == currentAttempt.attemptId)
                let withinConfirmationWindow: Bool = {
                    let elapsed = now.timeIntervalSince(currentAttempt.began)
                    return elapsed >= 0 && elapsed < 30
                }()
                // Retry confirmation uses exact attemptId when both sides know it, falling back to
                // recoveryOfferId only for legacy hosts without attemptId, and ONLY during the 30s window.
                let freshAttemptId = fresh.attemptId?.trimmingCharacters(in: .whitespacesAndNewlines)
                let matchesAnsweredFailure: Bool
                if let answered = currentAttempt.answeredFailureId, let freshAttemptId, !freshAttemptId.isEmpty {
                    matchesAnsweredFailure = (freshAttemptId == answered)
                } else {
                    matchesAnsweredFailure =
                        currentAttempt.recoveryOfferId != nil && fresh.recoveryOffer == currentAttempt.recoveryOfferId
                }
                let isAnsweredRecovery = matchesAnsweredFailure && withinConfirmationWindow
                let lastFailureEndedAttempt: Bool = {
                    guard !freshIsRunning, let last = fresh.lastFailure else { return false }
                    let lastId = last.attemptId.trimmingCharacters(in: .whitespacesAndNewlines)
                    if let prior = currentAttempt.priorLastFailureId, !lastId.isEmpty, lastId == prior {
                        return false
                    }
                    if let answered = currentAttempt.answeredFailureId, !lastId.isEmpty, lastId == answered {
                        return !withinConfirmationWindow && last.target == currentAttempt.version
                    }
                    if let attemptId = currentAttempt.attemptId?.trimmingCharacters(in: .whitespacesAndNewlines),
                        !attemptId.isEmpty
                    {
                        return lastId == attemptId
                    }
                    return last.target == currentAttempt.version
                }()
                let hasEnded: Bool =
                    lastFailureEndedAttempt
                    || (!isAnsweredRecovery
                        && {
                            switch fresh.phase {
                            case .updated:
                                return fresh.current == currentAttempt.version && (fresh.target == nil || matches)
                            case .rolledBack:
                                return matches && fresh.current == currentAttempt.current
                            case .failed, .manual:
                                return matches
                            default:
                                return false
                            }
                        }())
                if hasEnded || (!freshIsRunning && isAttemptExpired(currentAttempt, at: now)) {
                    clearAttempt()
                } else {
                    if matches {
                        if !isAnsweredRecovery, let freshAttemptId = fresh.attemptId {
                            currentAttempt.attemptId = freshAttemptId
                        }
                        currentAttempt.lastStage = fresh.phase == .checking ? fresh.stage : nil
                        currentAttempt.lastProgress = fresh.progress
                        persistAttempt(currentAttempt)
                    }
                    if matches && freshIsRunning {
                        notice = nil
                    } else if matches && (isAnsweredRecovery || fresh.phase == .available)
                        && withinConfirmationWindow
                    {
                        notice = "Waiting for confirmation…"
                    } else {
                        notice = unconfirmed
                    }
                }
            }
            if unseenFailureKey != nil {
                completedCapsuleVersion = nil
            }
        case .unavailable where attempt.map { isAttemptExpired($0, at: now) } ?? true,
            .inactive where attempt.map { isAttemptExpired($0, at: now) } ?? true:
            hasLoaded = true
            lastContactAt = now
            clearAttempt()
            status = nil
            clearLostSince()
            silentFor = nil
            notice = nil
            if case .unavailable = reply { notice = "Check for updates in Life on your computer." }
        default:
            hasLoaded = true
            if let existing = lostSince {
                if now < existing { persistLostSince(now) }
            } else {
                persistLostSince(now)
            }
            let elapsed = max(0, now.timeIntervalSince(lostSince ?? now))
            silentFor = elapsed
            if elapsed < 15 {
                notice = "Restarting Life…"
                return 5
            }
            if elapsed < 90 {
                notice = "Waiting for Life to reconnect…"
                return 5
            }
            if elapsed < 600 {
                notice = "This is taking longer than usual"
                return 15
            }
            notice = "Your \(deviceLabel) isn’t answering"
            return 60
        }
        if let attempt {
            if (0..<600).contains(now.timeIntervalSince(attempt.began)) { return 5 }
            notice = unconfirmed
        }
        // One accepted on the computer has no attempt here; the computer rewrites its progress every five seconds.
        return isInProgress || isSettling ? 5 : 60
    }

    /// Updated and working, while the computer still watches it and could put the old version back.
    public var isSettling: Bool { status?.phase == .updated && status?.capabilities == [] }

    private var unconfirmed: String { "The update isn’t confirmed yet. Life keeps checking." }

    /// Passive status refresh (GET only, never queues a new feed check).
    public func refreshNow(for life: PairedLife, exchange: Exchange) async {
        guard !sending else { return }
        _ = await refresh(life, exchange: exchange)
    }

    /// Explicit owner-triggered check: posts `{ action: "check" }` when supported and waits up to 12s
    /// (covering Windows 5s pickup + feed lookup + publish) for a newer `lastCheckedAt` or offer change.
    public func checkNow(
        for life: PairedLife,
        pollAttempts: Int = 13,
        pollDelayNanoseconds: UInt64 = 1_000_000_000,
        exchange: Exchange
    ) async {
        guard !sending else { return }
        if pairing != life {
            _ = await refresh(life, exchange: exchange)
        }
        checkingNow = true
        lastCheckConfirmed = false
        manualCheckState = .checking
        defer { checkingNow = false }
        let beforeCheckedAt = status?.lastCheckedAt
        let beforeOffer = status?.offer
        var postedCheck = false
        if let shown = status, let decision = HostUpdate.Decision(status: shown, action: .check) {
            let reply = await send(decision, to: life.target, via: exchange)
            if case .received = reply { postedCheck = true }
        }
        if !postedCheck {
            _ = await refresh(life, exchange: exchange)
            manualCheckState = .unconfirmed
            return
        }
        for attemptIndex in 0..<max(1, pollAttempts) {
            if attemptIndex > 0, pollDelayNanoseconds > 0 {
                do { try await Task.sleep(nanoseconds: pollDelayNanoseconds) } catch {
                    manualCheckState = .unconfirmed
                    return
                }
            }
            _ = await refresh(life, exchange: exchange)
            let updatedCheckedAt = status?.lastCheckedAt
            if (updatedCheckedAt != nil && updatedCheckedAt != beforeCheckedAt) || status?.offer != beforeOffer {
                lastCheckConfirmed = true
                manualCheckState = .confirmed
                return
            }
        }
        manualCheckState = .unconfirmed
    }

    public func choose(
        _ action: HostUpdate.Action, status shown: HostUpdate, for life: PairedLife, at now: Date = Date(),
        exchange: Exchange
    )
        async
    {
        let allowed: Bool
        switch action {
        case .update, .later: allowed = canChoose
        case .skip: allowed = canChoose || (shown.recoveryOffer != nil && later == nil && !sending && attempt == nil)
        case .retry: allowed = shown.recoveryOffer != nil && later == nil && !sending && attempt == nil
        case .check: allowed = !sending
        case .cancel: allowed = !sending && HostUpdate.Decision(status: shown, action: .cancel) != nil
        }
        guard pairing == life, status == shown, allowed,
            let decision = HostUpdate.Decision(status: shown, action: action)
        else { return }
        let isTwoDevice: Bool
        if coordination == .computerFirst {
            isTwoDevice = true
        } else {
            isTwoDevice = false
        }
        sending = true
        revision += 1
        readSeq += 1
        appliedSeq = readSeq
        let began = revision
        if (action == .update || action == .retry), let version = shown.target {
            let trimmedAttemptId = shown.attemptId?.trimmingCharacters(in: .whitespacesAndNewlines)
            let answeredAttemptId =
                (action == .retry && trimmedAttemptId?.isEmpty == false) ? trimmedAttemptId : nil
            let trimmedPriorLastFailureId = shown.lastFailure?.attemptId.trimmingCharacters(in: .whitespacesAndNewlines)
            let priorLastFailureId =
                (action == .update && trimmedPriorLastFailureId?.isEmpty == false) ? trimmedPriorLastFailureId : nil
            let pending = Attempt(
                origin: life.origin, client: life.clientID, version: version, current: shown.current, began: now,
                attemptId: action == .retry ? nil : shown.attemptId,
                recoveryOfferId: action == .retry ? shown.recoveryOffer : nil,
                answeredFailureId: answeredAttemptId,
                priorLastFailureId: priorLastFailureId,
                coordinatedTwoDevice: isTwoDevice)
            persistAttempt(pending)
        }
        let reply = await send(decision, to: life.target, via: exchange)
        guard revision == began, pairing == life else { return }
        sending = false
        revision += 1
        readSeq += 1
        appliedSeq = readSeq
        switch reply {
        case .received:
            if action == .cancel {
                clearAttempt()
                notice = "Stopping the update…"
            } else if (action == .later || action == .skip), let offer = shown.offer ?? shown.recoveryOffer {
                later = (offer, now.addingTimeInterval(30))
                onOfferCleared?()
                notice = "Saving your choice…"
            } else {
                onOfferCleared?()
                notice = action == .update || action == .retry ? "Starting the update…" : "Saving your choice…"
            }
        case .stale, .unavailable:
            clearAttempt()
            status = nil
            notice = "This update is no longer available. Checking again…"
        default:
            persistLostSince(now)
            silentFor = 0
            notice = "Waiting for Life to reconnect…"
        }
    }

    private func send(_ decision: HostUpdate.Decision?, to target: PairingTarget, via exchange: Exchange) async
        -> HostUpdate.Response?
    {
        do {
            return try await exchange(target, decision)
        } catch {
            return nil
        }
    }
}
