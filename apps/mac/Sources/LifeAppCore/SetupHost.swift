import CoreGraphics
import Foundation
import LifeAppWire

/// Approval state of the embedded `SMAppService.daemon` root unlock helper (`com.ericedouard.life.unlock.plist`).
public enum UnlockDaemonStatus: Equatable, Sendable {
    case enabled
    case requiresApproval
    case notRegistered
    case notFound
}

/// What setup does outside its own state: the helper's commands, his browser, the window, his defaults and the clock.
/// Life.app passes the real ones (`SetupWindow.swift`); tests pass fakes that replay a flow.
@MainActor
public struct SetupHost {
    /// One helper command to its end: its exit code, what it printed and its errors; `input` goes to its stdin.
    public typealias Ran = (code: Int32, out: String, err: String)

    public let progress: SetupProgress
    let runHelper: @MainActor ([String], String?) async -> Ran
    let streamHelper: @MainActor ([String], @escaping @MainActor (String) -> Void) async -> Int32
    let streamHelperWithInput: (@MainActor ([String], String?, @escaping @MainActor (String) -> Void) async -> Int32)?
    let readComputer: @MainActor () async -> Result<Computer, HelperReadFailure>
    let readLanguageMode: @MainActor ([String], Bool) async -> Result<LanguageMode, HelperReadFailure>
    /// `defaults read MobileMeAccounts Accounts`'s output: where his iCloud address is.
    let icloudAccounts: @MainActor () async -> String
    /// A page in his default browser, or a pane of System Settings.
    let open: @MainActor (URL) -> Void
    /// Life to the front, back from his browser.
    let activate: @MainActor () -> Void
    let closeWindow: @MainActor () -> Void
    /// A messaging network's sign-in window, by its name, its title and whether it downloads the messaging server first;
    /// `done` runs once it closes.
    let signIn: @MainActor (String, String, Bool, @escaping @MainActor () -> Void) -> Void
    /// The pairing link as a QR image; nil when it can't be drawn.
    let qrImage: (String) -> CGImage?
    /// Where his place in setup is kept.
    let defaults: UserDefaults
    let sleep: @MainActor (Duration) async throws -> Void
    /// Whether he can see setup's window now: not closed, minimized or covered.
    let isWindowVisible: @MainActor () -> Bool
    /// Plays a WAV from its start, or stops the one playing (nil); false when it can't be played.
    let playClip: @MainActor (Data?) -> Bool
    /// Current `SMAppService.daemon` registration state for the embedded unlock helper.
    let unlockDaemonStatus: @MainActor () -> UnlockDaemonStatus
    /// Registers the embedded unlock helper via `SMAppService.daemon` and returns its resulting state.
    let registerUnlockDaemon: @MainActor () -> UnlockDaemonStatus
    /// Opens macOS System Settings > General > Login Items & Extensions.
    let openLoginItems: @MainActor () -> Void
    /// Reads all ten macOS permissions from Life's own runtime (never SSH).
    let readPermissions: @MainActor (Bool) async -> PermissionsSnapshot
    /// Prompts for or opens System Settings for a single permission row.
    let askPermission: @MainActor (PermissionID, PermissionState) async -> Void
    /// Clears macOS's own entry of Life for one permission (`PermissionID.clearableService`); false when it couldn't.
    let clearPermission: @MainActor (PermissionID) async -> Bool
    /// How many times System Settings came to the front since Life opened.
    let systemSettingsVisits: @MainActor () -> Int
    /// This launch of Life: a permission macOS turns on only after a reopen is judged by a later one.
    let launchID: String
    /// Relaunches Life.app so macOS activates switched-on FDA / Screen Recording grants.
    let reopenApp: @MainActor () -> Void

    public init(
        progress: SetupProgress? = nil,
        run: @escaping @MainActor ([String], String?) async -> Ran,
        stream: @escaping @MainActor ([String], @escaping @MainActor (String) -> Void) async -> Int32,
        streamInput: (@MainActor ([String], String?, @escaping @MainActor (String) -> Void) async -> Int32)? = nil,
        computer: @escaping @MainActor () async -> Result<Computer, HelperReadFailure>,
        languageMode: @escaping @MainActor ([String], Bool) async -> Result<LanguageMode, HelperReadFailure>,
        icloudAccounts: @escaping @MainActor () async -> String,
        open: @escaping @MainActor (URL) -> Void,
        activate: @escaping @MainActor () -> Void,
        closeWindow: @escaping @MainActor () -> Void,
        signIn: @escaping @MainActor (String, String, Bool, @escaping @MainActor () -> Void) -> Void,
        qrImage: @escaping (String) -> CGImage?,
        defaults: UserDefaults,
        sleep: @escaping @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        isWindowVisible: @escaping @MainActor () -> Bool = { true },
        playClip: (@MainActor (Data?) -> Bool)? = nil,
        unlockDaemonStatus: @escaping @MainActor () -> UnlockDaemonStatus = { .notFound },
        registerUnlockDaemon: @escaping @MainActor () -> UnlockDaemonStatus = { .notFound },
        openLoginItems: @escaping @MainActor () -> Void = {},
        readPermissions: @escaping @MainActor (Bool) async -> PermissionsSnapshot = { _ in
            PermissionsSnapshot(states: Dictionary(uniqueKeysWithValues: PermissionID.allCases.map { ($0, .off) }))
        },
        askPermission: @escaping @MainActor (PermissionID, PermissionState) async -> Void = { _, _ in },
        clearPermission: @escaping @MainActor (PermissionID) async -> Bool = { _ in false },
        systemSettingsVisits: @escaping @MainActor () -> Int = { 0 },
        launchID: String = UUID().uuidString,
        reopenApp: @escaping @MainActor () -> Void = {}
    ) {
        self.progress = progress ?? SetupProgress { await run($0, nil) }
        runHelper = run
        streamHelper = stream
        streamHelperWithInput = streamInput
        readComputer = computer
        readLanguageMode = languageMode
        self.icloudAccounts = icloudAccounts
        self.open = open
        self.activate = activate
        self.closeWindow = closeWindow
        self.signIn = signIn
        self.qrImage = qrImage
        self.defaults = defaults
        self.sleep = sleep
        self.isWindowVisible = isWindowVisible
        let player = ClipPlayer()
        self.playClip = playClip ?? { player.play($0) }
        self.unlockDaemonStatus = unlockDaemonStatus
        self.registerUnlockDaemon = registerUnlockDaemon
        self.openLoginItems = openLoginItems
        self.readPermissions = readPermissions
        self.askPermission = askPermission
        self.clearPermission = clearPermission
        self.systemSettingsVisits = systemSettingsVisits
        self.launchID = launchID
        self.reopenApp = reopenApp
    }

    func run(_ args: [String], input: String? = nil) async -> Ran {
        let end = args.first == "connect-google" ? progress.start(.google, at: .sources) : nil
        let result = await runHelper(args, input)
        end?(result.code == 0 ? .ok : Task.isCancelled ? .cancelled : .failed)
        return result
    }

    /// What `work` answered, or nil when it took longer than `limit` or its caller was cancelled: then `work` is
    /// cancelled, which ends a helper command Life.app runs so it can be (`Helper.stream`, `Helper.runCancellable`).
    func within<Answer: Sendable>(
        _ limit: Duration, _ work: @escaping @MainActor () async -> Answer
    ) async -> Answer? {
        let running = Task { await work() }
        let deadline = Task {
            do { try await sleep(limit) } catch { return }
            running.cancel()
        }
        defer { deadline.cancel() }
        let answer = await withTaskCancellationHandler {
            await running.value
        } onCancel: {
            running.cancel()
        }
        return running.isCancelled ? nil : answer
    }

    func stream(_ args: [String], input: String? = nil, _ line: @escaping @MainActor (String) -> Void) async -> Int32 {
        let operation: SetupProgress.Operation? =
            switch args {
            case ["sign-in", "claude"]: .claude
            case ["sign-in", "codex"]: .codex
            case ["sign-in", "openrouter"]: .openRouter
            default: nil
            }
        let end = operation.map { progress.start($0, at: .ai) }
        let code: Int32
        if let streamHelperWithInput {
            code = await streamHelperWithInput(args, input, line)
        } else if let input {
            let ran = await runHelper(args, input)
            for outLine in ran.out.split(separator: "\n", omittingEmptySubsequences: true) {
                line(String(outLine))
            }
            code = ran.code
        } else {
            code = await streamHelper(args, line)
        }
        end?(code == 0 ? .ok : .failed)
        return code
    }

    func computer() async -> Result<Computer, HelperReadFailure> { await readComputer() }

    func languageMode(languages: [String], capable: Bool) async -> Result<LanguageMode, HelperReadFailure> {
        await readLanguageMode(languages, capable)
    }
}
