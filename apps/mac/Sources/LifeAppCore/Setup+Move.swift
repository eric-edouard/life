import Foundation
import LifeAppWire

/// Active view mode inside the Move Life setup step.
public enum MoveMode: Equatable, Sendable {
    case arrive
    case choose
    case helper
    case leave
    case resting
    case restored
}

/// Active background operation inside the Move Life setup step.
public enum MoveBusyState: Equatable, Sendable {
    case discovering
    case preparing
    case resuming
    case restoring
}

/// Summary of what carried over after `restoreMove` succeeds.
public struct MoveRestoreSummary: Equatable, Sendable {
    public let lifeFiles: Int
    public let voiceRestored: Bool

    public init(lifeFiles: Int, voiceRestored: Bool) {
        self.lifeFiles = lifeFiles
        self.voiceRestored = voiceRestored
    }
}

extension Setup {
    /// Resolved Move Life mode, matching what `MoveStep` renders even when opened via deep link with `moveMode == nil`.
    public var effectiveMoveMode: MoveMode {
        if moveMode == .restored { return .restored }
        if moveMode == .arrive { return .arrive }
        if moveMode == .choose { return .choose }
        if moveMode == .helper { return .helper }
        if supervisor.info?.moveParked == true { return .resting }
        if let explicit = moveMode, explicit != .resting { return explicit }
        return supervisor.info?.started == true ? .leave : .arrive
    }

    func checkForMoveBeforeSignIn() {
        guard supervisor.info?.started == false, !moveSourcesLoaded, !checkingForMove, !choseNewLife else { return }
        checkingForMove = true
        Task { @MainActor [weak self] in
            await self?.discoverMoveSources()
            self?.checkingForMove = false
        }
    }

    /// Discovery starts after Mac access. Offer the same choice before sign-in if Welcome has already passed.
    public var moveOffer: MoveSource? {
        guard supervisor.info?.started == false, !isAIRunning else { return nil }
        if step == .computer || (step == .ai && !choseNewLife && !needsIdentityConfirmation) {
            return moveSources.first
        }
        return nil
    }

    public func startNewLife() {
        choseNewLife = true
        if step == .computer {
            host.progress.reached(.computer)
            begin()
        }
    }

    /// Discovers existing Life backup repositories in cloud folders (and an optional custom folder).
    public func discoverMoveSources(extraFolder: String? = nil, silent: Bool = false) async {
        guard moveBusy != .discovering, moveBusy != .preparing, moveBusy != .restoring else { return }
        if !silent {
            moveBusy = .discovering
            moveError = nil
            moveErrorCode = nil
        }
        defer {
            if !silent { moveBusy = nil }
            moveSourcesLoaded = true
        }
        let args =
            if let extra = extraFolder?.trimmed, !extra.isEmpty {
                ["move", "discover", extra]
            } else {
                ["move", "discover"]
            }
        let ran = await host.run(args)
        guard ran.code == 0 else { return }
        let list: [MoveSource]
        do {
            list = try HelperRead.decode([MoveSource].self, from: Data(ran.out.utf8))
        } catch {
            return
        }
        moveSources = list
        if moveFolder.trimmed.isEmpty, let first = list.first {
            moveFolder = first.folder
        }
        let selected = list.first { $0.folder == moveFolder.trimmed }
        if moveErrorCode == "active_elsewhere", selected?.activeHost?.state != "active" {
            moveError = nil
            moveErrorCode = nil
        }
    }

    /// Opens the Move Life step in the chosen mode (and optional pre-selected folder).
    public func openMove(mode: MoveMode, folder: String? = nil) {
        moveMode = mode
        if let folder, !folder.trimmed.isEmpty {
            moveFolder = folder.trimmed
        }
        moveError = nil
        moveErrorCode = nil
        moveKeychainNotice = nil
        moveStageDetail = nil
        explicit = .move
        jump(to: .move)
        if mode == .arrive {
            Task { await discoverMoveSources() }
        }
    }

    /// Returns from "Move your Life here" back to Welcome (fresh Mac) or Resting (parked Mac).
    public func leaveMoveArrive() {
        guard moveBusy == nil else { return }
        moveError = nil
        moveErrorCode = nil
        moveKeychainNotice = nil
        moveStageDetail = nil
        if supervisor.info?.moveParked == true {
            moveMode = .resting
            return
        }
        moveMode = nil
        explicit = nil
        keep(.computer)
    }

    /// Prepares this Mac to move: runs verified Life + Voice backups, stops Voice, and enters resting state.
    public func prepareMove() async {
        guard moveBusy == nil else { return }
        moveBusy = .preparing
        moveError = nil
        moveErrorCode = nil
        moveStage = 0
        moveStageDetail = nil
        defer { moveBusy = nil }
        supervisor.pauseForMove()
        var reply: MoveCommandReply?
        let code = await host.stream(["move", "prepare", "--progress"]) { [weak self] line in
            guard let self else { return }
            if let event = Self.decodeMoveProgress(line) {
                self.moveStage = event.stage
                self.moveStageDetail = event.label
            } else if let decoded = Self.decodeMoveReply(line) {
                reply = decoded
            }
        }
        guard code == 0, reply?.ok == true else {
            moveError = reply?.error ?? "Life couldn’t prepare this Mac to move."
            moveErrorCode = reply?.code
            moveStageDetail = nil
            await supervisor.resumeFromMove()
            return
        }
        onPrepareMove?()
        moveStage = 4
        moveStageDetail = nil
        moveMode = .resting
        await supervisor.resumeFromMove()
    }

    /// Resumes Life on this Mac if you changed your mind before activating another computer.
    public func resumeMove() async {
        guard moveBusy == nil else { return }
        moveBusy = .resuming
        moveError = nil
        moveErrorCode = nil
        defer { moveBusy = nil }
        let ran = await host.run(["move", "resume"])
        let reply = Self.decodeMoveReply(ran.out)
        guard ran.code == 0, reply?.ok == true else {
            moveError = reply?.error ?? "Life couldn’t resume on this Mac."
            moveErrorCode = reply?.code
            return
        }
        await supervisor.refresh()
        await readSettings(refreshVoice: false)
        await readScreenAccess()
        explicit = nil
        jump(to: .pair)
    }

    /// Restores Life (and Voice) from `moveFolder` using `key` (sent via stdin, never argv), streaming real progress
    /// and showing a concise post-restore summary before handing off to unanswered onboarding steps (Pick #3 B).
    @discardableResult
    public func restoreMove(key: String? = nil, takeover: Bool = false) async -> Bool {
        let folder = moveFolder.trimmed
        let secret = (key ?? moveKey).trimmed
        guard moveBusy == nil, !folder.isEmpty, !secret.isEmpty else { return false }
        moveBusy = .restoring
        moveError = nil
        moveErrorCode = nil
        moveStage = 0
        moveStageDetail = nil
        defer { moveBusy = nil }
        var args = ["move", "restore", folder, "--key-stdin", "--progress"]
        if takeover { args.append("--takeover") }
        supervisor.pauseForMove()
        var reply: MoveCommandReply?
        let code = await host.stream(args, input: "\(secret)\n") { [weak self] line in
            guard let self else { return }
            if let event = Self.decodeMoveProgress(line) {
                self.moveStage = event.stage
                self.moveStageDetail = event.label
            } else if let decoded = Self.decodeMoveReply(line) {
                reply = decoded
            }
        }
        guard code == 0, reply?.ok == true else {
            moveError = reply?.error ?? "Life couldn’t restore from that backup."
            moveErrorCode = reply?.code
            moveStageDetail = nil
            await supervisor.resumeFromMove()
            return false
        }
        moveStage = 4
        moveStageDetail = nil
        moveKey = ""
        // Persist pending move-permissions handoff immediately on commit so quitting/reopening on `.restored` never loses it.
        host.defaults.set(true, forKey: Self.movePermissionsPending)
        host.defaults.removeObject(forKey: Self.permissionsCompleted)
        moveRestoreSummary = MoveRestoreSummary(
            lifeFiles: reply?.lifeFiles ?? 0,
            voiceRestored: reply?.voiceRestored == true
        )
        moveMode = .restored
        await supervisor.resumeFromMove()
        await readSettings(refreshVoice: false)
        await readScreenAccess()
        return true
    }

    /// Leaves the post-restore summary and hands off into C0's unified Permissions screen in `.move` mode.
    public func continueAfterRestore() {
        moveMode = nil
        moveRestoreSummary = nil
        // Always open Permissions after a move restore commits, even when Full Disk Access is already on:
        // grants stay per-Mac, denied rows open automatically, and opt-outs from backup are preserved.
        permissionsMode = .move
        host.defaults.set(true, forKey: Self.movePermissionsPending)
        host.defaults.removeObject(forKey: Self.permissionsCompleted)
        explicit = .permissions
        keep(.permissions)
    }

    internal static func decodeMoveProgress(_ line: String) -> MoveProgressEvent? {
        let trimmed = line.trimmed
        guard trimmed.hasPrefix("{") else { return nil }
        do {
            let event = try HelperRead.decode(MoveProgressEvent.self, from: Data(trimmed.utf8))
            return event.type == "progress" ? event : nil
        } catch {
            return nil
        }
    }

    internal static func decodeMoveReply(_ out: String) -> MoveCommandReply? {
        for raw in out.split(separator: "\n").reversed() {
            let trimmed = String(raw).trimmed
            guard trimmed.hasPrefix("{") else { continue }
            do {
                return try HelperRead.decode(MoveCommandReply.self, from: Data(trimmed.utf8))
            } catch {
                continue
            }
        }
        return nil
    }
}
