import AppKit
import Foundation
import LifeAppCore
import LifeAppWire
import MacRecovery
import Sparkle

extension MacUpdates: SPUUserDriver {
    func tick(checkRequested: (() -> Bool)? = nil) {
        guard session.canPublish else { return }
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
                && (!tx.phase.terminal || session.status.target == nil || session.status.phase == "checking"),
                [tx.old, tx.target].contains(session.status.current)
            {
                session.status.target = tx.target
                session.status.attemptId = attemptId
                session.status.startedAt = tx.started
                switch tx.phase {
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
        defer { session.publish() }
        // Strict Sparkle session barrier: never admit a new offer or retry until the cancelling session unwinds.
        guard !session.isCancellingSparkleSession else { return }
        if automatic, session.remote == nil, session.status.phase == "failed",
            let target = session.status.target,
            let recoveryAction = session.recoveryChoice(now: Files.now)
        {
            if recoveryAction == .retry {
                session.pendingRetryTarget = target
                let started = (checkRequested ?? checkSilently)()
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
        guard automatic, let candidate = session.candidate, let choice = session.choice(now: Files.now),
            let reply = session.take(session.generation)
        else {
            if requested { _ = (checkRequested ?? checkSilently)() }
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

    private func cancelActiveRemote() {
        let cancelDl = cancelDownload
        cancelDownload = nil
        let cancelWait = cancelWaiting
        cancelWaiting = nil
        session.cancelRemote()
        cancelDl?.run()
        cancelWait?.run()
    }

    private func attemptFolder(for tx: Transaction) -> URL {
        session.root.appending(path: tx.id.uuidString)
    }

    private func downloadBeatAt(for tx: Transaction) -> Int64? {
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
                        session.fail(reason: "unknown")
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
                        session.fail(reason: "unknown")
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

    func updateFoundSuppression(for target: String, userInitiated: Bool) -> (suppressed: Bool, isPendingRetry: Bool) {
        let current = session.status.current
        let prior: Transaction.Phase? = readActiveTransaction().flatMap { tx in
            guard tx.target == target else { return nil }
            if (tx.phase == .prepared || tx.phase == .installing || tx.phase == .failed)
                && UpdateSession.isUserCancelled(tx, root: session.root)
            {
                return nil
            }
            return tx.phase
        }
        let isPendingRetry = session.pendingRetryTarget == target && automatic
        if session.pendingRetryTarget != nil { session.pendingRetryTarget = nil }
        let suppressed = Transaction.isSuppressed(
            prior: prior, refused: RefusedRelease.target(for: current, root: session.root) == target,
            userInitiated: userInitiated || isPendingRetry)
        return (suppressed, isPendingRetry)
    }

    func showUpdateFound(
        with item: SUAppcastItem, state: SPUUserUpdateState, reply: @escaping (SPUUserUpdateChoice) -> Void
    ) {
        let target = item.displayVersionString
        let current = session.status.current
        let (suppressed, isPendingRetry) = updateFoundSuppression(for: target, userInitiated: state.userInitiated)
        if suppressed && !state.userInitiated {
            reply(.dismiss)
            return
        }
        let tx = Transaction(
            old: current, target: target, shape: Files.shape(Files.app),
            feedShape: item.propertiesDictionary["sparkle:rollbackShape"] as? String)
        let allowed =
            !suppressed && automatic && state.stage == .notDownloaded && !item.isInformationOnlyUpdate
            && item.installationType == "application" && item.versionString == target
            && isInstalledBundleCheck() && tx.eligible(size: item.contentLength)
        let previewNotes = item.itemDescriptionFormat == "plain-text" ? item.itemDescription : nil
        if isPendingRetry && allowed {
            session.candidate = nil
            session.size = item.contentLength
            session.status.target = target
            session.status.notes = UpdateSession.phonePreviewNotes(previewNotes)
            session.status.lastCheckedAt = Files.now
            beginRemote(tx: tx, size: item.contentLength, reply: reply)
            return
        }
        session.candidate = allowed ? tx : nil
        session.size = item.contentLength
        let id = session.offer(
            target: target, notes: previewNotes,
            eligible: allowed,
            reply: reply)
        // Dismissing a resumed install would still install it at quit.
        let refusal: SPUUserUpdateChoice = state.stage == .installing ? .skip : .dismiss
        cancelPrompt = { [weak self] in self?.session.take(id)?(refusal) }
        standard.showUpdateFound(with: item, state: state) { [weak self] choice in
            guard let self, let winner = self.session.take(id) else { return }
            self.session.status.phase = choice == .install ? "downloading" : "desktop"
            self.session.status.deferred = choice != .install
            self.session.publish()
            winner(choice)
        }
    }

    func showReady(toInstallAndRelaunch reply: @escaping (SPUUserUpdateChoice) -> Void) {
        if session.isCancellingSparkleSession {
            reply(.skip)
            return
        }
        guard let tx = session.remote else {
            session.awaitRelaunch()
            var isAnswered = false
            let answer: (SPUUserUpdateChoice) -> Void = { choice in
                guard !isAnswered else { return }
                isAnswered = true
                reply(choice)
            }
            cancelPrompt = { answer(.skip) }
            standard.showReady { [weak self] choice in
                guard !isAnswered else { return }
                if choice == .install {
                    self?.session.beginLocalInstall()
                    LaunchOrigin.markUpdate()
                }
                answer(choice)
            }
            return
        }
        // Sparkle documents that dismissing here permits installation on quit. Skip cancels without skipping version.
        guard !session.ready, session.status.phase != "failed" else { reply(.skip); return }
        var replied = false
        let sendReply: (SPUUserUpdateChoice) -> Void = { choice in
            guard !replied else { return }
            replied = true
            reply(choice)
        }
        session.ready = true
        session.status.stage = nil
        session.status.stageAt = Files.now
        session.status.progress = nil
        session.status.reason = supervisor?.drainBlocker
        session.status.capabilities = ["check", "cancel"]
        session.status.phase = "waiting"
        session.publish()
        cancelWaiting = (id: tx.id, run: { sendReply(.skip) })
        Task {
            // `sendReply` is one-shot: guarantee Sparkle's callback always fires even if cancelled/disabled mid-await.
            defer {
                if cancelWaiting?.id == tx.id { cancelWaiting = nil }
                sendReply(.skip)
            }
            while automatic, session.remote?.id == tx.id, session.status.phase == "waiting" {
                if session.takeCancel(now: Files.now) {
                    cancelActiveRemote()
                    return
                }
                guard let active = readActiveTransaction(), active.id == tx.id, active.phase == .installing else {
                    if session.remote?.id == tx.id {
                        session.fail(reason: "unknown")
                    }
                    return
                }
                guard active.canHandOver(now: Files.now, downloadBeatAt: downloadBeatAt(for: tx)) else {
                    if session.remote?.id == tx.id {
                        session.fail(reason: "busy_timeout")
                    }
                    return
                }
                session.status.reason = supervisor?.drainBlocker
                session.publish()
                let isReadyToDrain = canDrainCheck?() ?? (supervisor?.canDrain == true)
                if isReadyToDrain {
                    guard await canRelaunchCheck(tx), automatic, session.remote?.id == tx.id else {
                        if session.remote?.id == tx.id {
                            session.fail(reason: "unknown")
                        }
                        return
                    }
                    // Publish "installing" before draining so the phone sees it before gateway stops.
                    session.status.stage = nil
                    session.status.stageAt = Files.now
                    session.status.reason = nil
                    session.status.capabilities = ["check"]
                    session.status.phase = "installing"
                    session.publish()
                    let didDrain: Bool
                    if let drainAction {
                        didDrain = await drainAction()
                    } else if let supervisor {
                        didDrain = await supervisor.drainForUpdate()
                    } else {
                        didDrain = false
                    }
                    if didDrain {
                        drainedAttemptId = tx.id
                        guard await clearLifeCheck(), automatic, session.remote?.id == tx.id,
                            handOverAction?(tx) ?? handOver(tx)
                        else {
                            resumeWorkers(for: tx.id)
                            if session.remote?.id == tx.id {
                                session.fail(reason: "unknown")
                            }
                            return
                        }
                        if cancelWaiting?.id == tx.id { cancelWaiting = nil }
                        LaunchOrigin.markUpdate()
                        Self.letDialogsQuit(NSApp.windows)
                        sendReply(.install)
                        return
                    }
                    // Something became busy in the race window: return to waiting while canHandOver still holds.
                    if automatic, session.remote?.id == tx.id {
                        session.status.phase = "waiting"
                        session.status.reason = supervisor?.drainBlocker
                        session.status.capabilities = ["check", "cancel"]
                        session.publish()
                    }
                }
                do { try await pollDelay() } catch { return }
            }
        }
    }

    /// Sparkle's alerts block until he clicks, and its session waits for them. The session ends first, then the alert
    /// opens from the run loop, not the main queue, so everything else in Life goes on under it.
    static func tell(_ acknowledgement: () -> Void, _ alert: @escaping @MainActor () -> Void) {
        acknowledgement()
        RunLoop.main.perform { MainActor.assumeIsolated { alert() } }
    }

    /// macOS refuses to quit an app under an open dialog, so a question left on the Mac would stall the installer.
    static func letDialogsQuit(_ windows: [NSWindow]) {
        for window in windows { window.preventsApplicationTerminationWhenModal = false }
    }

    /// Tells the watcher the installer takes over now, so its ten minutes count from here.
    private func handOver(_ tx: Transaction) -> Bool {
        guard let active = readActiveTransaction(), active.id == tx.id,
            active.canHandOver(now: Files.now, downloadBeatAt: downloadBeatAt(for: tx))
        else {
            return false
        }
        do { try Files.save(Files.now, attemptFolder(for: tx).appending(path: "install")) } catch {
            HelperRead.log(error)
            return false
        }
        return true
    }

    private func resumeWorkers(for attemptId: UUID) {
        guard drainedAttemptId == attemptId else { return }
        drainedAttemptId = nil
        Task { await supervisor?.start() }
    }

    @concurrent nonisolated private static func arm(_ tx: Transaction, size: UInt64) async throws {
        try tx.arm(size: size, launch: Helper.launchRecoveryAgent)
    }

    @concurrent nonisolated static func clearLife() async -> Bool { LifeProcesses.clear() }

    @concurrent nonisolated static func canRelaunch(_ tx: Transaction) async -> Bool {
        tx.canRelaunch()
    }

    func show(_ request: SPUUpdatePermissionRequest, reply: @escaping (SUUpdatePermissionResponse) -> Void) {
        standard.show(request, reply: reply)
    }
    func showUserInitiatedUpdateCheck(cancellation: @escaping () -> Void) {
        standard.showUserInitiatedUpdateCheck(cancellation: cancellation)
    }
    func showUpdateReleaseNotes(with data: SPUDownloadData) {
        if session.remote == nil && !session.isCancellingSparkleSession {
            standard.showUpdateReleaseNotes(with: data)
        }
    }
    func showUpdateReleaseNotesFailedToDownloadWithError(_ error: any Error) {
        if session.remote == nil && !session.isCancellingSparkleSession {
            standard.showUpdateReleaseNotesFailedToDownloadWithError(error)
        }
    }
    func showUpdateNotFoundWithError(_ error: any Error, acknowledgement: @escaping () -> Void) {
        session.pendingRetryTarget = nil
        if session.isCancellingSparkleSession {
            acknowledgement()
            return
        }
        if let tx = session.remote {
            session.fail(reason: "download")
            resumeWorkers(for: tx.id)
            acknowledgement()
            return
        }
        session.status = UpdateStatus(current: session.status.current, lastCheckedAt: Files.now)
        session.publish()
        Self.tell(acknowledgement) { [standard] in standard.showUpdateNotFoundWithError(error) {} }
    }
    func showUpdaterError(_ error: any Error, acknowledgement: @escaping () -> Void) {
        LaunchOrigin.forgetUpdate()
        session.pendingRetryTarget = nil
        if session.isCancellingSparkleSession {
            acknowledgement()
            return
        }
        let reason = UpdateSession.failureReason(for: error)
        if let tx = session.remote {
            session.fail(reason: reason)
            resumeWorkers(for: tx.id)
            acknowledgement()
            return
        }
        if session.status.target != nil { session.fail(reason: reason) }
        Self.tell(acknowledgement) { [standard] in standard.showUpdaterError(error) {} }
    }
    func showDownloadInitiated(cancellation: @escaping () -> Void) {
        if session.isCancellingSparkleSession {
            cancellation()
            return
        }
        guard let tx = session.remote else {
            standard.showDownloadInitiated(cancellation: cancellation)
            return
        }
        if automatic {
            cancelDownload = (id: tx.id, run: cancellation)
        } else {
            cancellation()
        }
    }
    func showDownloadDidReceiveExpectedContentLength(_ length: UInt64) {
        if session.isCancellingSparkleSession { return }
        if session.remote == nil { standard.showDownloadDidReceiveExpectedContentLength(length) }
        session.expect(length)
    }
    func showDownloadDidReceiveData(ofLength length: UInt64) {
        if session.isCancellingSparkleSession { return }
        if let tx = session.remote {
            let now = Files.now
            if now - lastDownloadBeatAt >= 15_000 {
                lastDownloadBeatAt = now
                let folder = attemptFolder(for: tx)
                if FileManager.default.fileExists(atPath: folder.path) {
                    do { try Files.save(now, folder.appending(path: "download-beat")) } catch {
                        HelperRead.log(error)
                    }
                }
            }
        } else {
            standard.showDownloadDidReceiveData(ofLength: length)
        }
        session.receive(length)
    }
    func showDownloadDidStartExtractingUpdate() {
        if session.isCancellingSparkleSession { return }
        if let tx = session.remote {
            if cancelDownload?.id == tx.id { cancelDownload = nil }
        } else {
            cancelDownload = nil
            standard.showDownloadDidStartExtractingUpdate()
            session.awaitRelaunch()
        }
    }
    func showExtractionReceivedProgress(_ progress: Double) {
        if session.isCancellingSparkleSession { return }
        if session.remote == nil { standard.showExtractionReceivedProgress(progress) }
    }
    func showInstallingUpdate(
        withApplicationTerminated terminated: Bool, retryTerminatingApplication retry: @escaping () -> Void
    ) {
        if session.isCancellingSparkleSession { return }
        if session.remote == nil {
            standard.showInstallingUpdate(withApplicationTerminated: terminated, retryTerminatingApplication: retry)
        }
    }
    func showUpdateInstalledAndRelaunched(_ relaunched: Bool, acknowledgement: @escaping () -> Void) {
        if session.isCancellingSparkleSession {
            acknowledgement()
            return
        }
        if session.remote != nil { session.status.phase = "checking"; session.publish(); acknowledgement(); return }
        Self.tell(acknowledgement) { [standard] in standard.showUpdateInstalledAndRelaunched(relaunched) {} }
    }
    func dismissUpdateInstallation() {
        cancelPrompt = nil
        if session.isCancellingSparkleSession {
            session.isCancellingSparkleSession = false
            if session.remote == nil {
                cancelDownload = nil
                cancelWaiting = nil
                session.reset()
                session.publish()
            }
            return
        }
        if session.remote == nil { standard.dismissUpdateInstallation() }
        let activeId = session.remote?.id ?? session.activeSparkleAttemptId
        session.endDownload()
        if let activeId {
            resumeWorkers(for: activeId)
            if cancelDownload?.id == activeId { cancelDownload = nil }
            if cancelWaiting?.id == activeId { cancelWaiting = nil }
        } else {
            cancelDownload = nil
            cancelWaiting = nil
        }
        session.reset()
        session.publish()
    }
    func showUpdateInFocus() {
        if session.remote == nil && !session.isCancellingSparkleSession {
            standard.showUpdateInFocus?()
        }
    }
}
