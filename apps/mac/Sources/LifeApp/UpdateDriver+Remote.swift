import AppKit
import Foundation
import LifeAppCore
import LifeAppWire
import MacRecovery
import Sparkle

extension MacUpdates {
    func tick(checkRequested: (() -> Bool)? = nil) {
        guard !StorageState.shared.isPreparing, session.canPublish else { return }
        do { try Files.prepare(session.root) } catch { return }
        session.clearParked()
        if session.remote != nil, session.takeCancel(now: Files.now) {
            cancelActiveRemote()
            return
        }
        if let tx = readActiveTransaction() {
            if !tx.phase.terminal, let workers = supervisor?.updateWorkers {
                let health = Health(
                    attempt: tx.id, version: session.status.current, gateway: workers.gateway,
                    workers: workers.workers, started: session.started)
                do { try Files.save(health, tx.folder.appending(path: "health")) } catch { HelperRead.log(error) }
            }
            if tx.phase == .updated {
                session.clearLastFailureOnSuccess(updatedAt: tx.since)
            }
            let attemptId = tx.id.uuidString.lowercased()
            if session.remote == nil && !session.isCancellingSparkleSession
                && !UpdateSession.isIgnoredTransaction(tx, root: session.root)
                && (!tx.phase.terminal || session.status.target == nil || session.status.phase == "checking"
                    || isFinishing),
                [tx.old, tx.target].contains(session.status.current)
            {
                session.status.target = tx.target
                session.status.attemptId = attemptId
                session.status.startedAt = tx.started
                switch tx.phase {
                case .preflight where isServing(tx), .validating where isServing(tx):
                    // Life works. The watcher goes on for its 90 seconds and can still put the old version back.
                    session.status.phase = "updated"
                    session.status.stage = nil
                    session.status.progress = nil
                    session.status.dataState = nil
                    session.status.capabilities = []
                case .preflight:
                    session.status.phase = "checking"
                    session.status.stage = "preparing"
                case .migrating:
                    session.status.phase = "checking"
                    session.status.stage = "migrating"
                    if let step = tx.migrationStep {
                        session.status.progress = UpdateProgress(
                            completed: step, total: tx.migrationTotal, unit: "steps")
                    }
                case .validating:
                    session.status.phase = "checking"
                    session.status.stage = "verifying"
                case .restarting:
                    session.status.phase = "checking"
                    session.status.stage = "restarting"
                case .restoring, .restored:
                    session.status.phase = "checking"
                    session.status.stage = "recovering"
                case .updated:
                    session.status.phase = "updated"
                    session.status.stage = nil
                    session.status.progress = nil
                    session.status.dataState = "verified"
                    session.status.recoveryOfferId = nil
                    session.status.capabilities = ["check"]
                case .rolledBack:
                    // Keep rolledBack computer-only on Mac (no phone retry advertised).
                    session.status.phase = "rolledBack"
                    session.status.stage = nil
                    session.status.progress = nil
                    session.status.dataState = "restored"
                    session.status.recoveryOfferId = nil
                    session.status.capabilities = ["check"]
                    session.recordTerminalFailure(
                        attemptId: attemptId, phase: "rolledBack", target: tx.target, reason: session.status.reason,
                        dataState: "restored", at: tx.since)
                case .repairNeeded:
                    session.status.phase = "manual"
                    session.status.stage = "recovering"
                    session.status.progress = nil
                    session.status.dataState = nil
                    session.status.recoveryOfferId = nil
                    session.status.capabilities = ["check"]
                    session.recordTerminalFailure(
                        attemptId: attemptId, phase: "manual", target: tx.target, reason: session.status.reason,
                        dataState: nil, at: tx.since)
                case .failed:
                    session.status.phase = "failed"
                    session.status.stage = nil
                    session.status.progress = nil
                    session.status.dataState = tx.hasCrossedWriteBoundary ? nil : "untouched"
                    if session.status.dataState == "untouched" {
                        if session.status.recoveryOfferId == nil { session.issueRecoveryOffer() }
                        session.status.capabilities = ["check", "retry", "skip"]
                    } else {
                        session.status.recoveryOfferId = nil
                        session.status.capabilities = ["check"]
                    }
                    session.recordTerminalFailure(
                        attemptId: attemptId, phase: "failed", target: tx.target, reason: session.status.reason,
                        dataState: session.status.dataState, at: tx.since)
                case .manual:
                    session.status.phase = "manual"
                    session.status.stage = nil
                    session.status.progress = nil
                    session.status.recoveryOfferId = nil
                    session.status.capabilities = ["check"]
                    session.recordTerminalFailure(
                        attemptId: attemptId, phase: "manual", target: tx.target, reason: session.status.reason,
                        dataState: nil, at: tx.since)
                default:
                    session.status.phase = "checking"
                }
            }
        }
        defer {
            downloadAhead()
            session.publish()
        }
        // Strict Sparkle session barrier: never admit a new offer or retry until the cancelling session unwinds.
        guard !session.isCancellingSparkleSession else { return }
        // Nothing new starts while the last update can still be put back. A phone's check waits, for its minute.
        guard !isWatched else { return }
        let check = checkRequested ?? checkSilently
        if checksOnceSettled, automatic, session.remote == nil {
            checksOnceSettled = false
            _ = check()
        }
        if automatic, session.remote == nil, session.status.phase == "failed",
            let target = session.status.target,
            let recoveryAction = session.recoveryChoice(now: Files.now)
        {
            if recoveryAction == .retry {
                session.pendingRetryTarget = target
                let started = check()
                if !started {
                    session.pendingRetryTarget = nil
                    session.issueRecoveryOffer()
                    session.status.capabilities = ["check", "retry", "skip"]
                }
            } else if recoveryAction == .skip {
                session.markFailureCleared(
                    attemptId: session.status.attemptId, phase: session.status.phase, target: target,
                    reason: session.status.reason, dataState: session.status.dataState,
                    at: Files.now)
                session.status = UpdateStatus(
                    current: session.status.current, lastCheckedAt: session.status.lastCheckedAt)
            }
            return
        }
        let requested = session.takeCheck(enabled: automatic, now: Files.now)
        guard automatic, let candidate = session.candidate, let choice = session.choice(now: Files.now) else {
            if requested || (automatic && session.isStale(now: Files.now) && NSApp?.isActive != true) {
                if session.isAsking || session.status.offerId != nil {
                    if session.canRefresh { refreshOffer() }
                } else {
                    _ = check()
                }
            }
            startRefreshCheck(check)
            return
        }
        guard let reply = session.take(session.generation) else {
            answerUnasked(choice, target: candidate.target)
            startRefreshCheck(check)
            return
        }
        standard.dismissUpdateInstallation()
        if choice == .later {
            session.status.deferred = true
            session.status.phase = "desktop"
            session.status.capabilities = ["check"]
            reply(.dismiss)
            return
        }
        if choice == .skip {
            session.status.deferred = nil
            session.status.target = nil
            session.status.notes = nil
            session.status.phase = "current"
            session.status.capabilities = ["check"]
            reply(.skip)
            return
        }
        let tx = Transaction(
            old: candidate.old, target: candidate.target, shape: candidate.shape,
            targetShape: candidate.targetShape, recoveryProtocol: candidate.recoveryProtocol)
        beginRemote(tx: tx, size: session.size, reply: reply)
    }

    /// Keeps the file of the standing offer ready while his switch is on, and nothing once no offer stands.
    private func downloadAhead() {
        guard session.refresh == nil else { return }
        session.status.downloaded = nil
        guard let downloadsAhead else { return }
        guard automatic, downloadsAhead else {
            ahead.clear()
            return
        }
        guard !session.isActive else { return }
        if ["available", "desktop"].contains(session.status.phase), let offered,
            offered.version == session.status.target
        {
            ahead.want(offered)
            if ahead.ready == offered { session.status.downloaded = true }
        } else if session.status.phase == "updated"
            || (session.status.phase == "current" && session.status.lastCheckedAt != nil)
        {
            ahead.clear()
        }
    }

    /// The new version runs all its workers, its connector answers and no conversion is under way.
    private func isServing(_ tx: Transaction) -> Bool {
        guard session.status.current == tx.target, let gateway = servingGateway(),
            let serving = Files.read(Serving.self, session.root.appending(path: "serving.json")),
            serving.pid == gateway, serving.at >= session.started, Files.now - serving.at < 25_000
        else { return false }
        // Before the write boundary, only a version that stores data the same way has nothing left to convert.
        return tx.phase == .validating
            || (tx.effectiveTargetShape == tx.shape
                && Files.read(MigrationProgress.self, attemptFolder(for: tx).appending(path: "migration.json")) == nil)
    }

    /// Shown as updated while the watcher still watches.
    private var isFinishing: Bool { session.status.phase == "updated" && session.status.dataState == nil }

    /// The last update's watcher hasn't settled yet.
    var isWatched: Bool {
        guard session.remote == nil, let tx = readActiveTransaction(), !tx.phase.terminal else { return false }
        return tx.target == session.status.current && !UpdateSession.isIgnoredTransaction(tx, root: session.root)
    }

    /// Looks the offer on screen up again: Sparkle finds nothing newer while its own question about it is open.
    private func refreshOffer() {
        cancelPrompt = nil
        standard.dismissUpdateInstallation()
        session.beginRefresh()
    }

    /// Sparkle needs a moment to end its session, so this is tried at each tick until the lookup starts.
    private func startRefreshCheck(_ check: () -> Bool) {
        guard automatic, let refresh = session.refresh, !refresh.isChecking, check() else { return }
        session.noteRefreshChecking()
    }

    /// His answer to an offer Sparkle has no session for, while it is looked up again or after that failed.
    private func answerUnasked(_ choice: Decision.Action, target: String) {
        switch choice {
        case .update:
            session.acceptUnasked(target: target)
        case .skip:
            session.pendingSkipTarget = target
            session.candidate = nil
            session.status = UpdateStatus(
                current: session.status.current, lastCheckedAt: session.status.lastCheckedAt)
            if session.refresh == nil { session.beginRefresh() }
        default:
            session.candidate = nil
            session.status.deferred = true
            session.status.phase = "desktop"
            session.status.capabilities = ["check"]
        }
    }

    /// A lookup Life started ended and Sparkle offered nothing: it says so nowhere else.
    func lookupEnded(isGone: Bool, reason: String = "download") {
        // Ending Sparkle's old session for a refresh is reported here too: only the lookup's own end counts.
        guard session.refresh?.isChecking != false else { return }
        if session.pendingRetryTarget != nil {
            session.pendingRetryTarget = nil
            session.endRefresh(isGone: false)
            session.fail(reason: reason)
        } else if session.refresh?.isChecking == true {
            session.endRefresh(isGone: isGone)
            session.publish()
        }
    }

    func cancelActiveRemote() {
        let cancelDl = cancelDownload
        cancelDownload = nil
        let cancelWait = cancelWaiting
        cancelWaiting = nil
        session.cancelRemote()
        cancelDl?.run()
        cancelWait?.run()
    }

    func attemptFolder(for tx: Transaction) -> URL {
        session.root.appending(path: tx.id.uuidString)
    }

    func downloadBeatAt(for tx: Transaction) -> Int64? {
        Files.read(Int64.self, attemptFolder(for: tx).appending(path: "download-beat"))
    }

    func beginRemote(tx: Transaction, size: UInt64, reply: @escaping (SPUUserUpdateChoice) -> Void) {
        var replied = false
        let sendReply: (SPUUserUpdateChoice) -> Void = { choice in
            guard !replied else { return }
            replied = true
            reply(choice)
        }
        lastDownloadBeatAt = 0
        session.begin(tx)
        cancelWaiting = (id: tx.id, run: { sendReply(.dismiss) })
        Task {
            // `sendReply` is one-shot: guarantee Sparkle's callback always fires even if cancelled/disabled mid-await.
            defer {
                if cancelWaiting?.id == tx.id { cancelWaiting = nil }
                sendReply(.dismiss)
            }
            do {
                guard await waitBeforeArm(tx) else {
                    if session.remote?.id == tx.id {
                        session.fail(reason: "busy_timeout")
                    }
                    return
                }
                if let armAction {
                    try await armAction(tx, size)
                } else {
                    try await Self.arm(tx, size: size)
                }
                let folder = attemptFolder(for: tx)
                if session.remote?.id != tx.id {
                    // Cancelled or disabled while LifeRecovery created tx.folder: mark and cancel the newly armed tx.
                    do { try Files.save(tx.id, folder.appending(path: "user-cancel")) } catch {
                        HelperRead.log(error)
                    }
                    do { try Files.save(tx.id, folder.appending(path: "cancel")) } catch {
                        HelperRead.log(error)
                    }
                    return
                }
                guard automatic, session.remote?.id == tx.id, let prepared = readActiveTransaction(),
                    prepared.id == tx.id, prepared.phase == .prepared
                else {
                    if session.remote?.id == tx.id {
                        session.fail(reason: "watcher")
                    }
                    return
                }
                // Immediately begin downloading without a second `.prepared` idle gate (authoritative drain runs in `showReady`).
                try Files.save(tx.id, folder.appending(path: "begin"))
                for _ in 0..<50 {
                    if readActiveTransaction()?.phase == .installing { break }
                    try await Task.sleep(for: .milliseconds(200))
                }
                guard automatic, session.remote?.id == tx.id, let active = readActiveTransaction(),
                    active.id == tx.id, active.phase == .installing
                else {
                    if session.remote?.id == tx.id {
                        session.fail(reason: "watcher")
                    }
                    return
                }
                if cancelWaiting?.id == tx.id { cancelWaiting = nil }
                session.status.stage = nil
                session.status.stageAt = Files.now
                session.status.reason = nil
                session.status.progress = nil
                session.status.capabilities = ["check", "cancel"]
                session.status.phase = "downloading"
                session.publish()
                sendReply(.install)
            } catch {
                if session.remote?.id == tx.id {
                    session.fail(reason: UpdateSession.failureReason(for: error))
                }
            }
        }
    }

    /// Waits before arming `LifeRecovery` while the host is busy; respects cancel and 58-min ceiling.
    private func waitBeforeArm(_ tx: Transaction) async -> Bool {
        while automatic, session.remote?.id == tx.id, session.status.phase == "waiting" {
            if session.takeCancel(now: Files.now) {
                cancelActiveRemote()
                return false
            }
            if Files.now - tx.started >= 3_480_000 { return false }
            session.status.reason = supervisor?.drainBlocker
            session.publish()
            if canDrainCheck?() ?? (supervisor?.canDrain == true) { return true }
            do { try await pollDelay() } catch { return false }
        }
        return false
    }
}
