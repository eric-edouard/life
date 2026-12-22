import AppKit
import Foundation
import LifeAppCore
import LifeAppWire
import MacRecovery
import Sparkle

extension MacUpdates: SPUUserDriver {
    func tick(checkRequested: (() -> Void)? = nil) {
        guard session.canPublish else { return }
        do { try Files.prepare(session.root) } catch { return }
        if let tx = Transaction.active, tx.rehearsed {
            if !tx.phase.terminal, let workers = supervisor?.updateWorkers {
                let health = Health(
                    attempt: tx.id, version: session.status.current, gateway: workers.gateway,
                    workers: workers.workers, started: session.started)
                do { try Files.save(health, tx.folder.appending(path: "health")) } catch { HelperRead.log(error) }
            }
            if session.remote == nil
                && (!tx.phase.terminal || session.status.target == nil || session.status.phase == "checking"),
                [tx.old, tx.target].contains(session.status.current)
            {
                session.status.target = tx.target
                session.status.attemptId = tx.id.uuidString.lowercased()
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
                case .rolledBack:
                    session.status.phase = "rolledBack"
                    session.status.stage = nil
                    session.status.progress = nil
                    session.status.dataState = "restored"
                case .repairNeeded:
                    session.status.phase = "manual"
                    session.status.stage = "recovering"
                    session.status.progress = nil
                    session.status.dataState = nil
                case .failed:
                    session.status.phase = "failed"
                    session.status.stage = nil
                    session.status.progress = nil
                    session.status.dataState = tx.hasCrossedWriteBoundary ? nil : "untouched"
                case .manual:
                    session.status.phase = "manual"
                    session.status.stage = nil
                    session.status.progress = nil
                default:
                    session.status.phase = "checking"
                }
            }
        }
        defer { session.publish() }
        let requested = session.takeCheck(enabled: automatic, now: Files.now)
        guard automatic, let candidate = session.candidate, let choice = session.choice(now: Files.now),
            let reply = session.take(session.generation)
        else {
            if requested { (checkRequested ?? check)() }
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
        session.begin(tx)
        let size = session.size
        Task {
            do {
                guard await idle(tx) else { throw RecoveryError.unsafe }
                try await Self.arm(tx, size: size)
                guard await idle(tx), Transaction.active?.id == tx.id, Transaction.active?.phase == .prepared
                else { throw RecoveryError.unsafe }
                try Files.save(tx.id, tx.folder.appending(path: "begin"))
                for _ in 0..<50 {
                    if Transaction.active?.phase == .installing { break }
                    try await Task.sleep(for: .milliseconds(200))
                }
                guard automatic, session.remote?.id == tx.id, let active = Transaction.active,
                    active.id == tx.id, active.phase == .installing
                else { throw RecoveryError.unsafe }
                session.status.stage = nil
                session.status.progress = nil
                session.status.phase = "downloading"; session.publish()
                reply(.install)
            } catch { session.fail(); reply(.dismiss) }
        }
    }

    private func idle(_ tx: Transaction) async -> Bool {
        for _ in 0..<24 {
            guard automatic, session.remote?.id == tx.id, session.status.phase != "failed" else { return false }
            if supervisor?.canDrain == true { return true }
            do { try await Task.sleep(for: .seconds(5)) } catch { return false }
        }
        return false
    }

    func showUpdateFound(
        with item: SUAppcastItem, state: SPUUserUpdateState, reply: @escaping (SPUUserUpdateChoice) -> Void
    ) {
        let target = item.displayVersionString
        let suppressed =
            Transaction.active.map { prior in
                prior.rehearsed && prior.target == target
                    && [.rolledBack, .manual, .failed, .repairNeeded].contains(prior.phase)
            } ?? false
        if suppressed && !state.userInitiated {
            reply(.dismiss)
            return
        }
        let installedShape = Files.shape(Files.app) ?? ""
        let targetShape = (item.propertiesDictionary["sparkle:rollbackShape"] as? String) ?? installedShape
        let rawProtocol = item.propertiesDictionary["sparkle:recoveryProtocol"] as? String
        let recoveryProtocol = rawProtocol.flatMap(Int.init) ?? 2
        let shape = installedShape.isEmpty ? targetShape : installedShape
        let tx = Transaction(
            old: session.status.current, target: target, shape: shape,
            targetShape: targetShape.isEmpty ? nil : targetShape,
            recoveryProtocol: recoveryProtocol)
        let verifiedTargetProto: String?
        let verifiedPhoneProto: String?
        let metadataOk: Bool
        if let sig = item.propertiesDictionary["sparkle:releaseMetadataSignature"] as? String {
            if let sha = item.propertiesDictionary["sparkle:sha256"] as? String,
                let pubKey = Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") as? String
            {
                let targetProto = item.propertiesDictionary["sparkle:targetProtocolRange"] as? String
                let phoneProto = item.propertiesDictionary["sparkle:targetPhoneProtocolRange"] as? String
                let metadata = SignedReleaseMetadata(
                    recoveryProtocol: recoveryProtocol,
                    rollbackShape: targetShape,
                    sha256: sha,
                    size: item.contentLength,
                    targetPhoneProtocolRange: phoneProto,
                    targetProtocolRange: targetProto,
                    version: target
                )
                metadataOk = metadata.verify(signatureBase64: sig, publicKeyBase64: pubKey)
                verifiedTargetProto = metadataOk ? targetProto : nil
                verifiedPhoneProto = metadataOk ? phoneProto : nil
            } else {
                metadataOk = false
                verifiedTargetProto = nil
                verifiedPhoneProto = nil
            }
        } else {
            metadataOk = targetShape == shape
            verifiedTargetProto = nil
            verifiedPhoneProto = nil
        }
        let allowed =
            !suppressed && automatic && state.stage == .notDownloaded && !item.isInformationOnlyUpdate
            && item.installationType == "application" && item.versionString == target
            && metadataOk && Bundle.main.bundleURL.path == Files.app.path && tx.eligible(size: item.contentLength)
        session.candidate = allowed ? tx : nil
        session.size = item.contentLength
        let id = session.offer(
            target: target, notes: item.itemDescriptionFormat == "plain-text" ? item.itemDescription : nil,
            eligible: allowed,
            targetProtocolRange: verifiedTargetProto,
            targetPhoneProtocolRange: verifiedPhoneProto,
            reply: reply)
        standard.showUpdateFound(with: item, state: state) { [weak self] choice in
            guard let self, let winner = self.session.take(id) else { return }
            self.session.status.phase = choice == .install ? "downloading" : "desktop"
            self.session.status.deferred = choice != .install
            self.session.publish()
            winner(choice)
        }
    }

    func showReady(toInstallAndRelaunch reply: @escaping (SPUUserUpdateChoice) -> Void) {
        guard let tx = session.remote else { standard.showReady(toInstallAndRelaunch: reply); return }
        // Sparkle documents that dismissing here permits installation on quit. Skip cancels it.
        guard !session.ready, session.status.phase != "failed" else { reply(.skip); return }
        session.ready = true
        session.status.stage = nil
        session.status.progress = nil
        session.status.phase = "waiting"; session.publish()
        Task {
            guard await idle(tx), let supervisor, let active = Transaction.active, active.id == tx.id,
                active.phase == .installing,
                await Self.canRelaunch(tx), automatic,
                session.remote?.id == tx.id,
                await supervisor.drainForUpdate()
            else { session.fail(); reply(.skip); return }
            drained = true
            guard automatic, session.remote?.id == tx.id, Transaction.active?.phase == .installing else {
                resumeWorkers(); session.fail(); reply(.skip); return
            }
            session.status.stage = nil
            session.status.phase = "installing"; session.publish()
            reply(.install)
        }
    }

    private func resumeWorkers() {
        guard drained else { return }
        drained = false
        Task { await supervisor?.start() }
    }

    @concurrent nonisolated private static func arm(_ tx: Transaction, size: UInt64) async throws {
        try tx.arm(size: size, launch: Helper.launchRecoveryAgent)
    }

    @concurrent nonisolated private static func canRelaunch(_ tx: Transaction) async -> Bool {
        tx.canRelaunch()
    }

    func show(_ request: SPUUpdatePermissionRequest, reply: @escaping (SUUpdatePermissionResponse) -> Void) {
        standard.show(request, reply: reply)
    }
    func showUserInitiatedUpdateCheck(cancellation: @escaping () -> Void) {
        standard.showUserInitiatedUpdateCheck(cancellation: cancellation)
    }
    func showUpdateReleaseNotes(with data: SPUDownloadData) {
        if session.remote == nil { standard.showUpdateReleaseNotes(with: data) }
    }
    func showUpdateReleaseNotesFailedToDownloadWithError(_ error: any Error) {
        if session.remote == nil { standard.showUpdateReleaseNotesFailedToDownloadWithError(error) }
    }
    func showUpdateNotFoundWithError(_ error: any Error, acknowledgement: @escaping () -> Void) {
        if session.remote != nil { session.fail(); resumeWorkers(); acknowledgement(); return }
        session.status = UpdateStatus(current: session.status.current, lastCheckedAt: Files.now)
        session.publish()
        standard.showUpdateNotFoundWithError(error, acknowledgement: acknowledgement)
    }
    func showUpdaterError(_ error: any Error, acknowledgement: @escaping () -> Void) {
        if session.remote != nil { session.fail(); resumeWorkers(); acknowledgement(); return }
        if session.status.target != nil { session.fail() }
        standard.showUpdaterError(error, acknowledgement: acknowledgement)
    }
    func showDownloadInitiated(cancellation: @escaping () -> Void) {
        if session.remote == nil {
            standard.showDownloadInitiated(cancellation: cancellation)
        } else if automatic {
            cancelDownload = cancellation
        } else {
            cancellation()
        }
    }
    func showDownloadDidReceiveExpectedContentLength(_ length: UInt64) {
        if session.remote == nil {
            standard.showDownloadDidReceiveExpectedContentLength(length)
        } else if length > 0, length <= UInt64(Int.max) {
            session.expectedBytes = Int(length)
            session.status.progress = UpdateProgress(
                completed: session.downloadedBytes, total: Int(length), unit: "bytes")
        }
    }
    func showDownloadDidReceiveData(ofLength length: UInt64) {
        if session.remote == nil {
            standard.showDownloadDidReceiveData(ofLength: length)
        } else if length <= UInt64(Int.max) {
            session.downloadedBytes += Int(length)
            session.status.progress = UpdateProgress(
                completed: session.downloadedBytes, total: session.expectedBytes, unit: "bytes")
        }
    }
    func showDownloadDidStartExtractingUpdate() {
        cancelDownload = nil
        if session.remote == nil { standard.showDownloadDidStartExtractingUpdate() }
    }
    func showExtractionReceivedProgress(_ progress: Double) {
        if session.remote == nil { standard.showExtractionReceivedProgress(progress) }
    }
    func showInstallingUpdate(
        withApplicationTerminated terminated: Bool, retryTerminatingApplication retry: @escaping () -> Void
    ) {
        if session.remote == nil {
            standard.showInstallingUpdate(withApplicationTerminated: terminated, retryTerminatingApplication: retry)
        }
    }
    func showUpdateInstalledAndRelaunched(_ relaunched: Bool, acknowledgement: @escaping () -> Void) {
        if session.remote != nil { session.status.phase = "checking"; session.publish(); acknowledgement(); return }
        standard.showUpdateInstalledAndRelaunched(relaunched, acknowledgement: acknowledgement)
    }
    func dismissUpdateInstallation() {
        if session.remote == nil { standard.dismissUpdateInstallation() }
        session.endDownload()
        resumeWorkers()
        cancelDownload = nil
        session.reset()
        session.publish()
    }
    func showUpdateInFocus() { if session.remote == nil { standard.showUpdateInFocus() } }
}
