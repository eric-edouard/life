import CoreGraphics
import Foundation
import LifeAppWire

/// What setup does outside its own state: the helper's commands, his browser, the window, his defaults and the clock.
/// Life.app passes the real ones (`SetupWindow.swift`); tests pass fakes that replay a flow.
@MainActor
public struct SetupHost {
    /// One helper command to its end: its exit code, what it printed and its errors; `input` goes to its stdin.
    public typealias Ran = (code: Int32, out: String, err: String)

    let runHelper: @MainActor ([String], String?) async -> Ran
    let streamHelper: @MainActor ([String], @escaping @MainActor (String) -> Void) async -> Int32
    let readComputer: @MainActor () async -> Result<Computer, HelperReadFailure>
    let readLanguageMode: @MainActor ([String], Bool) async -> Result<LanguageMode, HelperReadFailure>
    /// `defaults read MobileMeAccounts Accounts`'s output: where his iCloud address is.
    let icloudAccounts: @MainActor () async -> String
    /// A page in his default browser, or a pane of System Settings.
    let open: @MainActor (URL) -> Void
    /// Life to the front, back from his browser.
    let activate: @MainActor () -> Void
    let closeWindow: @MainActor () -> Void
    /// A messaging network's sign-in window, by its name and title; `done` runs once it closes.
    let signIn: @MainActor (String, String, @escaping @MainActor () -> Void) -> Void
    /// The pairing link as a QR image; nil when it can't be drawn.
    let qrImage: (String) -> CGImage?
    /// Where his place in setup is kept.
    let defaults: UserDefaults
    let sleep: @MainActor (Duration) async throws -> Void

    public init(
        run: @escaping @MainActor ([String], String?) async -> Ran,
        stream: @escaping @MainActor ([String], @escaping @MainActor (String) -> Void) async -> Int32,
        computer: @escaping @MainActor () async -> Result<Computer, HelperReadFailure>,
        languageMode: @escaping @MainActor ([String], Bool) async -> Result<LanguageMode, HelperReadFailure>,
        icloudAccounts: @escaping @MainActor () async -> String,
        open: @escaping @MainActor (URL) -> Void,
        activate: @escaping @MainActor () -> Void,
        closeWindow: @escaping @MainActor () -> Void,
        signIn: @escaping @MainActor (String, String, @escaping @MainActor () -> Void) -> Void,
        qrImage: @escaping (String) -> CGImage?,
        defaults: UserDefaults,
        sleep: @escaping @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) {
        runHelper = run
        streamHelper = stream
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
    }

    func run(_ args: [String], input: String? = nil) async -> Ran { await runHelper(args, input) }

    func stream(_ args: [String], _ line: @escaping @MainActor (String) -> Void) async -> Int32 {
        await streamHelper(args, line)
    }

    func computer() async -> Result<Computer, HelperReadFailure> { await readComputer() }

    func languageMode(languages: [String], capable: Bool) async -> Result<LanguageMode, HelperReadFailure> {
        await readLanguageMode(languages, capable)
    }
}
