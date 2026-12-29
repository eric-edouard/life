import Foundation
import LifeWire
import Observation

@preconcurrency @MainActor @Observable public final class PluginChatSession {
    private struct PendingSend {
        let id: UUID
        let text: String
        let files: [PluginChat.OutboundFile]
        let isRetry: Bool
        let onRestore: (@MainActor () -> Void)?
        let onDrop: (@MainActor () -> Void)?
    }

    public let target: PairingTarget
    private let api: MCPLifeAPI?
    private let reconnectDelay: Duration
    public var chat: PluginChat
    public var draft = ""
    public var files: [PluginChat.OutboundFile] = []
    public var reply = ""
    public var problem: String?
    public var reconnecting = false
    public private(set) var gone = false
    public private(set) var busy = false
    public private(set) var deleting = false
    public private(set) var sending = false
    private var changedSwitches = false
    private var inFlight: PendingSend?
    private var uncertainSend: (text: String, files: [PluginChat.OutboundFile], id: UUID)?
    public private(set) var revision = 0
    public private(set) var resetCount = 0
    /// Called on Delete, session close, or `clearLocal()` so UI attachments drop their temp files immediately.
    @ObservationIgnored public var onClearLocal: (@MainActor () -> Void)?

    public init(
        _ chat: PluginChat, target: PairingTarget, api: MCPLifeAPI? = nil,
        reconnectDelay: Duration = .seconds(2)
    ) {
        self.chat = chat
        self.target = target
        self.api = api
        self.reconnectDelay = reconnectDelay
    }

    public var asksBeforeLeaving: Bool { !gone && !showsDeletion && (chat.asksBeforeLeaving || sending) }
    public var showsDeletion: Bool { deleting || chat.deletion != nil }

    public var switches: PluginChat.Switches {
        get { chat.switches }
        set {
            changedSwitches = true
            chat.switches = newValue
        }
    }

    /// Downloads a sent side-chat file to a temporary URL; caller deletes it once decoded.
    public func readFile(_ id: String) async -> URL? {
        guard let api else { return nil }
        do { return try await api.readPluginChatFile(id, for: target) } catch { return nil }
    }

    /// Drops all unsent local draft words, files, and temporary references (on page close or Delete).
    public func clearLocal() {
        draft = ""
        files = []
        inFlight?.onDrop?()
        inFlight = nil
        uncertainSend = nil
        problem = nil
        onClearLocal?()
        resetCount += 1
    }

    public func follow() async {
        guard let api else { return }
        while !Task.isCancelled && !gone {
            do {
                let active = try await api.streamPluginChat(for: target) { [weak self] event in
                    guard let self, !Task.isCancelled else { return }
                    receive(event)
                }
                try Task.checkCancellation()
                if !active {
                    clearLocal()
                    gone = true
                    return
                }
                // An unavailable plugin has no empty state after deletion. A 204 closes its page.
                if let state = try await api.pluginChat(for: target) {
                    try Task.checkCancellation()
                    receive(.chat(state))
                } else if !Task.isCancelled {
                    clearLocal()
                    gone = true
                    return
                }
            } catch MCPError.refused(let words) {
                if !Task.isCancelled { problem = words }
            } catch {}
            guard !Task.isCancelled else { return }
            reconnecting = true
            do { try await Task.sleep(for: reconnectDelay) } catch { return }
        }
    }

    private func receive(_ event: PluginChat.Event) {
        reconnecting = false
        switch event {
        case .reply(let words):
            if chat.isReplying && !showsDeletion { reply = words }
        case .chat(var next):
            if deleting && next.deletion == nil && !next.messages.isEmpty { return }
            if next.deletion != nil || !next.messages.isEmpty { changedSwitches = false }
            if changedSwitches { next.switches = chat.switches }
            if !next.isReplying || next.messages != chat.messages { reply = "" }
            if next.deletion != nil || (next.messages.isEmpty && (showsDeletion || !chat.messages.isEmpty)) {
                clearLocal()
                sending = false
                deleting = false
            }
            if let pending = inFlight,
                next.messages.contains(where: { $0.by == "owner" && UUID(uuidString: $0.id) == pending.id })
            {
                pending.onDrop?()
                inFlight = nil
                uncertainSend = nil
                sending = false
                problem = nil
            } else if sending && !busy && !next.isReplying {
                restoreInFlight()
                sending = false
                problem = "Couldn’t confirm the message. Try again."
            }
            chat = next
        }
    }

    private func restoreInFlight() {
        guard let pending = inFlight else { return }
        inFlight = nil
        guard !pending.isRetry else { return }
        if draft.isEmpty { draft = pending.text }
        if files.isEmpty { files = pending.files }
        pending.onRestore?()
    }

    public func send(
        _ text: String, files outboundFiles: [PluginChat.OutboundFile] = [],
        onRestore: (@MainActor () -> Void)? = nil, onDrop: (@MainActor () -> Void)? = nil
    ) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard chat.canSend, !busy, !sending, !showsDeletion, api != nil,
            !(trimmed.isEmpty && outboundFiles.isEmpty)
        else { return }
        if !chat.model.takesPictures && outboundFiles.contains(where: \.isImage) { return }
        let id =
            uncertainSend.flatMap { $0.text == text && $0.files == outboundFiles ? $0.id : nil } ?? UUID()
        sending = true
        draft = ""
        files = []
        inFlight = PendingSend(
            id: id, text: text, files: outboundFiles, isRetry: false, onRestore: onRestore, onDrop: onDrop)
        uncertainSend = (text, outboundFiles, id)
        perform(
            .send(
                id: id, text: text, model: chat.model.id, switches: switches,
                files: outboundFiles, again: nil))
    }

    /// Retries the last failed or stopped turn; when it had files, sends `again` so no file leaves the phone twice.
    public func retry() {
        guard let message = chat.retryMessage, chat.canSend, !busy, !sending, !showsDeletion, api != nil else {
            return
        }
        let hasFiles = !(message.files ?? []).isEmpty
        let id = UUID()
        sending = true
        inFlight = PendingSend(id: id, text: "", files: [], isRetry: true, onRestore: nil, onDrop: nil)
        perform(
            .send(
                id: id, text: hasFiles ? "" : message.text, model: chat.model.id, switches: switches,
                files: [], again: hasFiles ? message.id : nil))
    }

    public func perform(_ action: PluginChat.Action) {
        guard !busy, let api else { return }
        busy = true
        problem = nil
        if case .delete = action {
            deleting = true
            clearLocal()
        }
        Task {
            defer { busy = false }
            do {
                try await api.changePluginChat(action, for: target)
                if case .delete = action {
                    // Another device may have already finished deleting; apply a fresh state so "Deleting…" can't stick.
                    do {
                        if let state = try await api.pluginChat(for: target) {
                            receive(.chat(state))
                        } else {
                            deleting = false
                            clearLocal()
                            gone = true
                        }
                    } catch {}
                }
                // If the stream was reconnecting, wake it now without tearing down a healthy stream.
                if reconnecting { revision += 1 }
            } catch {
                if case .delete = action { deleting = false }
                if case .send = action {
                    restoreInFlight()
                    sending = false
                }
                if case MCPError.refused(let words) = error {
                    problem = words
                    if case .send = action { uncertainSend = nil }
                } else {
                    problem = "Couldn’t confirm that. Check the chat and try again."
                }
            }
        }
    }
}
