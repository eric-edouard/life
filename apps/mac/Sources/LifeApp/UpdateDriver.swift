import AppKit
import Foundation
import LifeAppCore
import LifeAppWire
import MacRecovery
import Sparkle

extension MacUpdates: SPUUserDriver {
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
        guard !StorageState.shared.isPreparing else { reply(.dismiss); return }
        let target = item.displayVersionString
        let current = session.status.current
        if isWatched, !state.userInitiated {
            checksOnceSettled = true
            reply(.dismiss)
            return
        }
        let isSkipped = session.pendingSkipTarget == target
        session.pendingSkipTarget = nil
        if isSkipped, !state.userInitiated {
            session.endRefresh(isGone: true)
            session.publish()
            reply(.skip)
            return
        }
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
        offered = state.stage == .notDownloaded ? Self.package(of: item, for: current) : nil
        let id = session.offer(
            target: target, notes: previewNotes,
            eligible: allowed,
            reply: reply)
        session.canRefresh = state.stage != .installing
        // Dismissing a resumed install would still install it at quit.
        let refusal: SPUUserUpdateChoice = state.stage == .installing ? .skip : .dismiss
        cancelPrompt = { [weak self] in self?.session.take(id)?(refusal) }
        standard.showUpdateFound(with: item, state: state) { [weak self] clicked in
            guard let self, let winner = self.session.take(id) else { return }
            // Life is about to move its files and open again, where the update is offered once more.
            let choice = clicked == .install && StorageState.shared.isPreparing ? .dismiss : clicked
            self.session.status.phase = choice == .install ? "downloading" : "desktop"
            self.session.status.deferred = choice != .install
            if choice == .skip {
                self.offered = nil
                self.ahead.clear()
            }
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
            var clearAgainAt: Int64?
            while automatic, session.remote?.id == tx.id, session.status.phase == "waiting" {
                if session.takeCancel(now: Files.now) {
                    cancelActiveRemote()
                    return
                }
                guard let active = readActiveTransaction(), active.id == tx.id, active.phase == .installing else {
                    if session.remote?.id == tx.id {
                        session.fail(reason: "watcher")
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
                if isReadyToDrain, Files.now >= clearAgainAt ?? 0 {
                    let refusal = await relaunchRefusal(tx)
                    guard refusal == nil, automatic, session.remote?.id == tx.id else {
                        if session.remote?.id == tx.id { session.fail(reason: refusal ?? "unknown") }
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
                        let leftover = await clearLeftovers()
                        if let leftover {
                            // Life comes back first, whatever is decided next.
                            drainedAttemptId = nil
                            await supervisor?.start()
                            guard automatic, session.remote?.id == tx.id else { return }
                            guard clearAgainAt == nil else {
                                session.fail(reason: leftover.rawValue)
                                return
                            }
                            clearAgainAt = Files.now + clearAgainAfterMs
                            session.status.phase = "waiting"
                            session.status.capabilities = ["check", "cancel"]
                            session.publish()
                            continue
                        }
                        guard automatic, session.remote?.id == tx.id, handOverAction?(tx) ?? handOver(tx) else {
                            resumeWorkers(for: tx.id)
                            if session.remote?.id == tx.id { session.fail(reason: "watcher") }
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

    @concurrent nonisolated static func arm(_ tx: Transaction, size: UInt64) async throws {
        try tx.arm(size: size, launch: Helper.launchRecoveryAgent)
    }

    @concurrent nonisolated static func clearLife() async -> LifeProcesses.Leftover? {
        LifeProcesses.clear()
    }

    @concurrent nonisolated static func relaunchRefusal(_ tx: Transaction) async -> String? {
        tx.relaunchRefusal()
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
        if session.refresh?.isChecking == true, session.remote == nil, !session.isCancellingSparkleSession {
            // Looking again behind the offer failed: what is on screen still stands.
            lookupEnded(isGone: false, reason: UpdateSession.failureReason(for: error))
            acknowledgement()
            return
        }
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
        // Sparkle ended its session for an offer that stays on the phone while it is looked up again.
        if session.refresh != nil, session.remote == nil, !session.isCancellingSparkleSession { return }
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

extension MacUpdates: SPUUpdaterDelegate {
    /// The file Sparkle would download over `current`: the change from that version where the feed has one.
    static func package(of item: SUAppcastItem, for current: String) -> AheadDownload.Package? {
        let file = item.deltaUpdates?[current] ?? item
        guard let url = file.fileURL, url.scheme == "https", file.contentLength > 0,
            let signature = (file.propertiesDictionary["enclosure"] as? [String: Any])?["sparkle:edSignature"]
                as? String
        else { return nil }
        return AheadDownload.Package(
            version: item.displayVersionString, url: url, size: file.contentLength, signature: signature)
    }

    /// The last word before Sparkle downloads: a file that is ready comes from this Mac. Anything else goes on as asked.
    nonisolated func updater(
        _: SPUUpdater, willDownloadUpdate _: SUAppcastItem, with request: NSMutableURLRequest
    ) {
        guard let url = request.url, let local = MainActor.assumeIsolated({ ahead.handOver(url) }) else { return }
        request.url = local
    }

    nonisolated func updater(
        _: SPUUpdater, didFinishUpdateCycleFor _: SPUUpdateCheck, error: (any Error)?
    ) {
        let found = error as NSError?
        let isGone = found == nil || (found?.domain == SUSparkleErrorDomain && found?.code == 1001)
        MainActor.assumeIsolated { lookupEnded(isGone: isGone) }
    }
}
