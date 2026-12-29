import Foundation
import LifeWire
import Observation

@preconcurrency @MainActor @Observable public final class PluginChatSession {
    public let target: PairingTarget
    private let api: MCPLifeAPI?
    private let reconnectDelay: Duration
    public var chat: PluginChat
    public var draft = ""
    public var reply = ""
    public var problem: String?
    public var reconnecting = false
    public private(set) var gone = false
    public private(set) var busy = false
    public private(set) var deleting = false
    public private(set) var sending = false
    private var changedSwitches = false
    private var uncertainSend: (text: String, id: UUID)?
    public private(set) var revision = 0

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
                    gone = true
                    return
                }
                // An unavailable plugin has no empty state after deletion. A 204 closes its page.
                if let state = try await api.pluginChat(for: target) {
                    try Task.checkCancellation()
                    receive(.chat(state))
                } else if !Task.isCancelled {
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
                draft = ""
                sending = false
                uncertainSend = nil
                problem = nil
                deleting = false
            }
            if let pending = uncertainSend,
                next.messages.contains(where: { $0.by == "owner" && UUID(uuidString: $0.id) == pending.id })
            {
                if draft == pending.text { draft = "" }
                uncertainSend = nil
                sending = false
                problem = nil
            } else if sending && !busy && !next.isReplying {
                sending = false
                problem = "Couldn’t confirm the message. Try again."
            }
            chat = next
        }
    }

    public func send(_ text: String) {
        guard chat.canSend, !busy, !sending, !showsDeletion, api != nil,
            !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { return }
        let id = uncertainSend.flatMap { $0.text == text ? $0.id : nil } ?? UUID()
        sending = true
        uncertainSend = (text, id)
        perform(.send(id: id, text: text, model: chat.model.id, switches: switches))
    }

    public func perform(_ action: PluginChat.Action) {
        guard !busy, let api else { return }
        busy = true
        problem = nil
        if case .delete = action { deleting = true }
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
                            gone = true
                        }
                    } catch {}
                }
                // If the stream was reconnecting, wake it now without tearing down a healthy stream.
                if reconnecting { revision += 1 }
            } catch {
                if case .delete = action { deleting = false }
                sending = false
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
