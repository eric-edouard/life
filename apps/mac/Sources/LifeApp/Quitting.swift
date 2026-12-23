import AppKit
import LifeAppWire

/// How Life ends. Only his own quit (the menu, ⌘Q, the Dock) lets this Mac sleep again; a script, an update, a logout or a
/// restart keeps Never sleep, or a closed Mac would fall asleep in the middle of an update.
@MainActor
final class Quitting {
    enum Choice { case close, quit, cancel }

    private let stop: () -> Void
    private let lift: () async -> Void
    private let terminate: () -> Void
    private let limit: Duration
    private(set) var isQuitting = false
    private var isOver = false

    /// `lift` gives up Life's hold on Never sleep, within `limit`: a stuck helper never keeps Life open.
    init(
        stop: @escaping () -> Void, lift: @escaping () async -> Void, terminate: @escaping () -> Void,
        limit: Duration = .seconds(5)
    ) {
        self.stop = stop
        self.lift = lift
        self.terminate = terminate
        self.limit = limit
    }

    /// His own quit. Never sleep's guard (the watcher) stops with Life, so Life's own hold goes too: a closed Mac in a bag
    /// never stays awake unwatched. Lifted after the watcher stops, so no tick holds it again.
    func quit() {
        guard !isQuitting else { return }
        isQuitting = true
        stop()
        let lifting = Task {
            await lift()
            end()
        }
        Task {
            do { try await Task.sleep(for: limit) } catch { HelperRead.log(error) }
            lifting.cancel()
            end()
        }
    }

    private func end() {
        guard !isOver else { return }
        isOver = true
        terminate()
    }

    /// macOS asks Life to end. The Dock's Quit is his: it goes through `quit()`. Anything else ends Life at once.
    func reply(
        to event: NSAppleEventDescriptor?,
        senderOf: (NSAppleEventDescriptor) -> String? = { event in
            event.attributeDescriptor(forKeyword: keySenderPIDAttr)
                .flatMap { NSRunningApplication(processIdentifier: $0.int32Value)?.bundleIdentifier }
        }
    ) -> NSApplication.TerminateReply {
        guard !isQuitting, let event, event.eventClass == kCoreEventClass, event.eventID == kAEQuitApplication,
            senderOf(event) == "com.apple.dock"
        else { return .terminateNow }
        quit()
        return .terminateCancel
    }

    /// ⌘Q over an open window asks first: many press it to close a window.
    static func ask(over window: NSWindow) async -> Choice {
        let alert = NSAlert()
        alert.messageText = "Quit Life?"
        alert.informativeText =
            "Life stops reading, answering and backing up until you open it again. To keep it running, close the window instead."
        alert.addButton(withTitle: "Close Window")
        alert.addButton(withTitle: "Quit Life")
        alert.addButton(withTitle: "Cancel")
        // An update still ends Life while it asks.
        alert.window.preventsApplicationTerminationWhenModal = false
        return choice(await alert.beginSheetModal(for: window))
    }

    static func choice(_ answer: NSApplication.ModalResponse) -> Choice {
        switch answer {
        case .alertFirstButtonReturn: .close
        case .alertSecondButtonReturn: .quit
        default: .cancel
        }
    }
}
