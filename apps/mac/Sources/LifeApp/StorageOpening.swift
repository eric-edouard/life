import AppKit
import LifeAppWire
import MacRecovery

/// Opens Life's encrypted folder at launch, before anything else of Life runs. It asks nothing: only when macOS has lost
/// the key, or the disk won't open, does a person see anything, and Life goes on trying behind it.
@MainActor internal enum StorageOpening {
    /// Right after a sign-in the Keychain or the disk may not answer yet.
    private static let quietFor: Duration = .seconds(60)
    private static let pause: Duration = .seconds(3)

    private enum Problem { case noKey, notOpened, wrongKey }
    private enum Answer { case quit, tryAgain, useKey(String) }

    /// False when he quits instead.
    internal static func open(_ storage: LifeStorage = .live) async -> Bool {
        let until = ContinuousClock.now + quietFor
        var problem = await attempt(storage)
        while problem != nil, ContinuousClock.now < until {
            do { try await Task.sleep(for: pause) } catch { return false }
            problem = await attempt(storage)
        }
        while let now = problem {
            let answer = ask(now, storage)
            // Opened behind the alert, whichever way it closed.
            if storage.isReady { return true }
            switch answer {
            case .quit: return false
            case .tryAgain: problem = await attempt(storage)
            case .useKey(let recoveryKey): problem = await recover(with: recoveryKey, storage)
            }
        }
        return true
    }

    @concurrent nonisolated private static func attempt(_ storage: LifeStorage) async -> Problem? {
        let wasLocked = !storage.isReady
        let opened = storage.open(key: { storage.volume.flatMap { Keychain.storageKey(of: $0.uuid) } })
        guard case .failure(let problem) = opened else {
            if wasLocked, storage.folder == LifeStorage.live.folder { StorageConverting.live.recordOpening() }
            return nil
        }
        return problem == .noKey ? .noKey : .notOpened
    }

    /// The recovery key opens the sealed copy, which goes back into the Keychain so the next start asks nothing.
    @concurrent nonisolated private static func recover(
        with recoveryKey: String, _ storage: LifeStorage
    ) async -> Problem? {
        guard let volume = storage.volume, let key = storage.key(recoveredWith: recoveryKey) else { return .wrongKey }
        guard case .success = storage.open(key: { key }) else { return .notOpened }
        _ = Keychain.saveStorageKey(key, of: volume.uuid)
        return nil
    }

    private static func ask(_ problem: Problem, _ storage: LifeStorage) -> Answer {
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
        let answer = show(problem, storage.hasSealedKey ? field : nil) { await attempt(storage) == nil }
        guard answer == .alertFirstButtonReturn else { return .quit }
        let typed = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        return typed.isEmpty ? .tryAgain : .useKey(typed)
    }

    /// Says that Life's files can't be opened while `isOver` goes on trying behind it. False when he quits instead.
    internal static func keepTrying(until isOver: @escaping @Sendable () async -> Bool) -> Bool {
        show(.notOpened, nil, until: isOver) != .alertSecondButtonReturn
    }

    private static func show(
        _ problem: Problem, _ field: NSTextField?, until isOver: @escaping @Sendable () async -> Bool
    ) -> NSApplication.ModalResponse {
        // What ends the alert when the disk answers late: nobody may be there to press a button.
        let retry = Task {
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
                guard await isOver() else { continue }
                if !Task.isCancelled { endAlert() }
                return
            }
        }
        // Never waited for: the disk may be what doesn't answer.
        defer { retry.cancel() }
        return show(problem, field)
    }

    /// `stopModal` is looked at after the next event, and nobody may be there to make one.
    private static func endAlert() {
        NSApp.stopModal(withCode: .abort)
        let nudge = NSEvent.otherEvent(
            with: .applicationDefined, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
            subtype: 0, data1: 0, data2: 0)
        if let nudge { NSApp.postEvent(nudge, atStart: true) }
    }

    private static func show(_ problem: Problem, _ field: NSTextField?) -> NSApplication.ModalResponse {
        NSApp.activate()
        let alert = NSAlert()
        alert.messageText = "Life can't open its files"
        alert.informativeText =
            switch problem {
            case .noKey: "This Mac lost the key to them. Your recovery key opens them again."
            case .notOpened:
                "They are safe on this Mac, and Life keeps trying."
                    + (field == nil ? "" : " Your recovery key can open them too.")
            case .wrongKey: "That isn't the recovery key for these files. Check it and try again."
            }
        if let field {
            field.placeholderString = "Recovery key"
            alert.accessoryView = field
            alert.window.initialFirstResponder = field
        }
        alert.addButton(withTitle: problem == .notOpened ? "Try Again" : "Open")
        alert.addButton(withTitle: "Quit")
        // A sign-out or restart still ends Life while it shows.
        alert.window.preventsApplicationTerminationWhenModal = false
        return alert.runModal()
    }
}
