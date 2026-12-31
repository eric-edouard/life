import AppKit
import MacRecovery

/// Opens Life's encrypted folder at launch, before anything else of Life runs. It asks nothing: only when macOS has lost
/// the key, or the disk won't open, does a person see anything, and Life goes on trying behind it.
@MainActor internal enum StorageOpening {
    /// Right after a sign-in the Keychain or the disk may not answer yet.
    private static let quietFor: Duration = .seconds(60)
    private static let pause: Duration = .seconds(3)

    private enum Answer { case open, quit, tryAgain, useKey(String) }

    /// False when he quits instead.
    internal static func open(_ storage: LifeStorage = .live) async -> Bool {
        let until = ContinuousClock.now + quietFor
        var problem = await attempt(storage)
        while problem != nil, ContinuousClock.now < until {
            do { try await Task.sleep(for: pause) } catch { return false }
            problem = await attempt(storage)
        }
        while let now = problem {
            switch await ask(now, storage) {
            case .open: return true
            case .quit: return false
            case .tryAgain: problem = await attempt(storage)
            case .useKey(let recoveryKey): problem = await recover(with: recoveryKey, storage)
            }
        }
        return true
    }

    @concurrent nonisolated private static func attempt(_ storage: LifeStorage) async -> LifeStorage.Problem? {
        let opened = storage.open(key: { storage.volume.flatMap { Keychain.storageKey(of: $0.uuid) } })
        guard case .failure(let problem) = opened else { return nil }
        return problem
    }

    /// The recovery key opens the sealed copy, which goes back into the Keychain so the next start asks nothing.
    @concurrent nonisolated private static func recover(
        with recoveryKey: String, _ storage: LifeStorage
    ) async -> LifeStorage.Problem? {
        guard let volume = storage.volume, let key = storage.key(recoveredWith: recoveryKey) else { return .noKey }
        guard case .success = storage.open(key: { key }) else { return .notOpened }
        _ = Keychain.saveStorageKey(key, of: volume.uuid)
        return nil
    }

    private static func ask(_ problem: LifeStorage.Problem, _ storage: LifeStorage) async -> Answer {
        // What ends the alert when the disk answers late: nobody may be there to press a button.
        let retry = Task.detached {
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(15)) } catch { return false }
                guard await attempt(storage) != nil else {
                    RunLoop.main.perform(inModes: [.modalPanel]) { MainActor.assumeIsolated { NSApp.abortModal() } }
                    return true
                }
            }
            return false
        }
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
        let response = show(problem, field)
        retry.cancel()
        if await retry.value { return .open }
        guard response == .alertFirstButtonReturn else { return .quit }
        let typed = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        return typed.isEmpty ? .tryAgain : .useKey(typed)
    }

    private static func show(_ problem: LifeStorage.Problem, _ field: NSTextField) -> NSApplication.ModalResponse {
        NSApp.activate()
        let alert = NSAlert()
        alert.messageText = "Life can't open its files"
        if problem == .noKey {
            alert.informativeText = "This Mac lost the key to them. Your recovery key opens them again."
            field.placeholderString = "Recovery key"
            alert.accessoryView = field
            alert.window.initialFirstResponder = field
            alert.addButton(withTitle: "Open")
        } else {
            alert.informativeText = "They are safe on this Mac. Life keeps trying to open them."
            alert.addButton(withTitle: "Try Again")
        }
        alert.addButton(withTitle: "Quit")
        return alert.runModal()
    }
}
