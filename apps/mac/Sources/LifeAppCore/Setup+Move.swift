import Foundation
import LifeAppWire

/// Active view mode inside the Move Life setup step.
public enum MoveMode: Equatable, Sendable {
    case arrive
    case leave
    case resting
}

/// Active background operation inside the Move Life setup step.
public enum MoveBusyState: Equatable, Sendable {
    case discovering
    case preparing
    case resuming
    case restoring
}

extension Setup {
    /// Discovers existing Life backup repositories in cloud folders (and an optional custom folder).
    public func discoverMoveSources(extraFolder: String? = nil) async {
        guard moveBusy != .discovering else { return }
        moveBusy = .discovering
        moveError = nil
        moveErrorCode = nil
        defer {
            moveBusy = nil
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
        explicit = .move
        jump(to: .move)
        if mode == .arrive {
            Task { await discoverMoveSources() }
        }
    }

    /// Prepares this Mac to move: runs verified Life + Voice backups, stops Voice, and enters resting state.
    public func prepareMove() async {
        guard moveBusy == nil else { return }
        moveBusy = .preparing
        moveError = nil
        moveErrorCode = nil
        moveStage = 1
        let ticker = Task { @MainActor [weak self] in
            while let self, self.moveBusy == .preparing, !Task.isCancelled {
                do { try await Task.sleep(for: .milliseconds(1800)) } catch { return }
                if self.moveStage < 2 { self.moveStage += 1 }
            }
        }
        defer {
            ticker.cancel()
            moveBusy = nil
        }
        supervisor.pauseForMove()
        let ran = await host.run(["move", "prepare"])
        let reply = Self.decodeMoveReply(ran.out)
        guard ran.code == 0, reply?.ok == true else {
            moveError = reply?.error ?? "Life couldn’t prepare this Mac to move."
            moveErrorCode = reply?.code
            await supervisor.resumeFromMove()
            return
        }
        onPrepareMove?()
        moveStage = 3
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

    /// Restores Life (and Voice) from `moveFolder` using `key` (sent via stdin, never argv), then hands off
    /// to existing unanswered onboarding steps (Pick #3 B).
    @discardableResult
    public func restoreMove(key: String? = nil, takeover: Bool = false) async -> Bool {
        let folder = moveFolder.trimmed
        let secret = (key ?? moveKey).trimmed
        guard moveBusy == nil, !folder.isEmpty, !secret.isEmpty else { return false }
        moveBusy = .restoring
        moveError = nil
        moveErrorCode = nil
        moveStage = 0
        let ticker = Task { @MainActor [weak self] in
            while let self, self.moveBusy == .restoring, !Task.isCancelled {
                do { try await Task.sleep(for: .milliseconds(2000)) } catch { return }
                if self.moveStage < 2 { self.moveStage += 1 }
            }
        }
        defer {
            ticker.cancel()
            moveBusy = nil
        }
        var args = ["move", "restore", folder, "--key-stdin"]
        if takeover { args.append("--takeover") }
        supervisor.pauseForMove()
        let ran = await host.run(args, input: "\(secret)\n")
        let reply = Self.decodeMoveReply(ran.out)
        guard ran.code == 0, reply?.ok == true else {
            moveError = reply?.error ?? "Life couldn’t restore from that backup."
            moveErrorCode = reply?.code
            await supervisor.resumeFromMove()
            return false
        }
        moveStage = 3
        moveKey = ""
        await supervisor.resumeFromMove()
        await readSettings(refreshVoice: false)
        await readScreenAccess()
        explicit = nil
        moveMode = nil
        if !fullDiskAccess {
            // Fresh Mac after restore: `started` is now true so `isKnown(.fullDiskAccess)` skips it in `live`.
            // Open `.fullDiskAccess` explicitly; `refresh()` clears `explicit` and advances once granted.
            explicit = .fullDiskAccess
            keep(.fullDiskAccess)
        } else {
            // Jump into existing onboarding after welcome — restored steps are skipped automatically (Pick #3 B).
            jump(to: live.first { $0 != .computer } ?? .pair)
        }
        return true
    }

    private static func decodeMoveReply(_ out: String) -> MoveCommandReply? {
        do {
            return try HelperRead.decode(MoveCommandReply.self, from: Data(out.utf8))
        } catch {
            return nil
        }
    }
}
