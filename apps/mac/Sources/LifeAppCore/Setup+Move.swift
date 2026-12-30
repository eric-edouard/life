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

extension Setup {
    /// Resolved Move Life mode, matching what `MoveStep` renders even when opened via deep link with `moveMode == nil`.
    public var effectiveMoveMode: MoveMode {
        if supervisor.currentRole == .helper { return .helper }
        if moveMode == .restored { return .restored }
        if moveMode == .arrive { return .arrive }
        if moveMode == .choose { return .choose }
        if moveMode == .helper { return .helper }
        if supervisor.currentRole == .parked || supervisor.info?.moveParked == true { return .resting }
        // Back after a restart, with nothing asked for: the list he was on.
        if moveMode == nil, explicit == nil, supervisor.info?.moveUnfinished == true { return .restored }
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
        if moveErrorCode == "active_elsewhere", selected?.isActiveElsewhere != true {
            moveError = nil
            moveErrorCode = nil
        }
    }

    /// Opens the Move Life step in the chosen mode (and optional pre-selected folder).
    public func openMove(mode: MoveMode, folder: String? = nil) {
        returnsToMoveList = false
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
        if supervisor.currentRole == .parked || supervisor.info?.moveParked == true {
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
        moveStage = catalog?.moveStages?.leave.count ?? moveStage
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
        await supervisor.start()
        await readSettings(refreshVoice: false)
        await readScreenAccess()
        explicit = nil
        jump(to: .pair)
    }

    /// Restores Life (and Voice) from `moveFolder` using `key` (sent via stdin, never argv), streaming real progress
    /// then showing what is left to reconnect (`moveLines`).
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
        moveStage = catalog?.moveStages?.arrive.count ?? moveStage
        moveStageDetail = nil
        moveKey = ""
        moveSummary = nil
        // What this Mac had before says nothing of the Life that just came.
        hasReadSettings = false
        moveMode = .restored
        await supervisor.resumeFromMove()
        await readSettings(refreshVoice: false)
        await readScreenAccess()
        return true
    }

    // MARK: - What is left after a move

    /// The move's list as it stands, this Mac's own permissions last; nil until it was read once.
    public var moveLines: [MoveLine]? {
        guard let moveSummary else { return nil }
        return moveSummary.lines
            + applicablePermissions.compactMap { id in
                guard !optedOutPermissions.contains(id) else { return nil }
                // Not read yet is not done.
                let state = movePermissions[id] ?? .fail
                return MoveLine(
                    id: id.rawValue, name: id.title(macOSMajor: macOSMajorVersion),
                    state: state.isOn ? .done : state == .fail ? .unknown : .todo, act: "Allow",
                    step: SetupStep.permissions.rawValue)
            }
    }

    /// Whether everything Life knows the old computer used works here. Which permissions count is known only once his settings were
    /// read.
    public var isMoveDone: Bool {
        hasReadSettings && moveLines?.allSatisfy { $0.state == .done || $0.isOptional == true } == true
    }

    /// Reads the list again while it shows: what he reconnected ticks by itself.
    func readMoveList() async {
        guard step == .move, effectiveMoveMode == .restored, moveBusy == nil else { return }
        let ran = await host.run(["move", "summary"])
        guard ran.code == 0 else { return }
        if !hasReadSettings { await readSettings(refreshVoice: false) }
        do {
            let read = try HelperRead.decode(MoveSummary?.self, from: Data(ran.out.utf8))
            // Before the list, so a permission's line never shows unread.
            movePermissions = await host.readPermissions(!applicableQuickPermissions.isEmpty).states
            // Life kept nothing of the move: that is said, never taken for done.
            moveSummary =
                read
                ?? MoveSummary(
                    brought: "Your memory came with it.",
                    lines: [MoveLine(id: "rest", name: "What else you used", state: .unknown)])
        } catch {
            HelperRead.log(error)
        }
    }

    /// Opens what reconnects a line; its page comes back to the list.
    public func openMoveLine(_ line: MoveLine) {
        guard let step = line.step.flatMap(SetupStep.init(rawValue:)) else { return }
        if step == .permissions {
            permissionsMode = .move
            // A Quit & Reopen on that page comes back to the list too.
            host.defaults.set(true, forKey: Self.movePermissionsPending)
            openPermissions(row: PermissionID(wireName: line.id), mode: .move)
        } else {
            jump(to: step)
        }
        returnsToMoveList = true
    }

    func showMoveList() {
        openMove(mode: .restored)
        Task { await refresh() }
    }

    /// "Done" ends the move; "Finish later" keeps its list in the Life menu.
    public func leaveMoveList() async {
        if isMoveDone { _ = await host.run(["move", "finish"]) }
        moveMode = nil
        end()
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
