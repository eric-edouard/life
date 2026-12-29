#if DEBUG
    import LifeThreadState
    import LifeWire
    import LifeTransport
    import LifeUI
    import SwiftUI

    struct PluginChatDemo: View {
        let state: String
        @State private var door = OutsideThreadDoor()

        var body: some View {
            PluginChatPreview(state: state, demoDoor: door)
                .outsideThreadDoor(door)
        }
    }

    struct PluginChatPreview: View {
        let state: String

        var demoDoor: OutsideThreadDoor?

        static var selected: String? {
            CommandLine.arguments.drop { $0 != "-pluginChatDemo" }.dropFirst().first
        }

        private static let previewTarget = PairingTarget(
            origin: URL(string: "https://example.invalid")!, clientID: "preview")

        var body: some View {
            if let chat = try? JSONDecoder().decode(PluginChat.self, from: Data(json.utf8)) {
                let session = PluginChatSession(chat, target: Self.previewTarget)
                if state == "pill" {
                    let model = MainSessionPillPresentation(
                        status: MainSessionStatus(
                            model: "Example Large",
                            context: .init(usedTokens: 42000, maxTokens: 100000)),
                        settings: nil, isCompacting: false, isWorking: false, isOutOfReach: false, now: .now)
                    MainSessionPill(
                        isExpanded: .constant(true), collapsedMaxWidth: 200, expandedWidth: 320, listRoom: 320,
                        openModelSettings: {}
                    )
                    .pillSurface(model, work: nil, isExpanded: true, isOutOfReach: false, plugin: session, now: .now)
                    .padding(.top).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                    .background(Palette.bg)
                } else if state == "leave", demoDoor == nil {
                    LeavePluginChat(session: session, close: {}, keep: {})
                } else {
                    PluginChatPage(session: session)
                        .environment(demoDoor ?? OutsideThreadDoor())
                        .onAppear {
                            if let demoDoor, demoDoor.lifePath.isEmpty {
                                demoDoor.open(.pluginChat(session), animated: false, zoom: .system)
                                if state == "leave" { demoDoor.keepPages(0, in: .life) }
                            }
                            if state == "stream" {
                                session.reply = "**The call.** You already have a full afternoon."
                            }
                        }
                }
            }
        }

        private var json: String {
            let model = #"{"id":"example-large","name":"Example Large"}"#
            let ended = state == "failed" || state == "stopped" ? state : "done"
            let deletion = state == "deleting" || state == "retrying" ? "\"\(state)\"" : "null"
            let missing =
                state == "unavailable" || state == "unavailableEmpty"
                ? #""This plugin is no longer available.""# : "null"
            var messages = [
                #"{"id":"1","by":"owner","text":"Can I fit four hours of work into Thursday afternoon?","at":"2026-01-01T10:01:00Z","ended":"done"}"#,
                #"{"id":"2","by":"model","text":"Only if you clear **two more hours**. You have:\n- a call at `15:00`\n- prep before it","at":"2026-01-01T10:02:00Z","ended":"done"}"#,
                #"{"id":"3","by":"owner","text":"What do I cut?","at":"2026-01-01T10:03:00Z","ended":"done"}"#,
            ]
            if state != "stream" {
                let text = ended == "done" ? "The call. Send a short update instead." : ""
                messages.append(
                    """
                    {"id":"4","by":"model","text":"\(text)","at":"2026-01-01T10:04:00Z","ended":"\(ended)"}
                    """)
            }
            if state == "empty" || state == "unavailableEmpty" { messages = [] }
            return """
                {"name":"Side chat","model":\(model),"models":[\(model)],
                "switches":{"continueConversation":true,"knowsSituation":true,"accessToLife":false},
                "messages":[\(messages.joined(separator: ","))],"isReplying":\(state == "stream"),
                "deletion":\(deletion),"unavailable":\(missing)}
                """
        }
    }

    #Preview("Pill") { PluginChatPreview(state: "pill") }
    #Preview("Empty") { PluginChatPreview(state: "empty") }
    #Preview("Chat") { PluginChatPreview(state: "chat") }
    #Preview("Replying") { PluginChatPreview(state: "stream") }
    #Preview("Leave") { PluginChatPreview(state: "leave") }
    #Preview("Unavailable") { PluginChatPreview(state: "unavailable") }
    #Preview("Deleting") { PluginChatPreview(state: "deleting") }
    #Preview("Retrying") { PluginChatPreview(state: "retrying") }
    #Preview("Failed") { PluginChatPreview(state: "failed") }
    #Preview("Stopped") { PluginChatPreview(state: "stopped") }
#endif
