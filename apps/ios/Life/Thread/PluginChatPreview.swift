#if DEBUG
    import LifeThreadState
    import LifeTransport
    import LifeUI
    import LifeWire
    import SwiftUI
    import UIKit
    import UniformTypeIdentifiers

    struct PluginChatDemo: View {
        let state: String
        @State private var door = OutsideThreadDoor()
        @State private var didPush = false
        @AppStorage(Appearance.key) private var appearance = Appearance.auto
        @Environment(\.systemRailEdge) private var sideBar

        var body: some View {
            PageRouter(path: Bindable(door).lifePath.rootStack) {
                Group {
                    if didPush && door.lifePath.isEmpty {
                        Text("Left plugin chat")
                            .font(.body15)
                            .foregroundStyle(Palette.muted)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .background(Palette.bg.ignoresSafeArea())
                    } else {
                        Color.clear.background(Palette.bg.ignoresSafeArea())
                    }
                }
                .navigationDestination(for: OutsideThreadDoor.Shown.self) { page in
                    if case .plugin(.chat(let session)) = page.what {
                        PluginChatPage(
                            session: session,
                            demoOpensPill: state.hasSuffix("Open")
                        )
                    }
                }
            }
            .overlay {
                if state == "pill" || !didPush {
                    PluginChatPreview(state: state, demoDoor: door, onPushed: { didPush = true })
                }
            }
            .outsideThreadDoor(door)
            .environment(\.hasTrailingSideBar, sideBar == .trailing)
            .environment(\.phoneLayout, PhoneLayout(width: nil, rail: sideBar))
            .preferredColorScheme(appearance.scheme)
        }
    }

    struct PluginChatPreview: View {
        let state: String

        var demoDoor: OutsideThreadDoor?
        var onPushed: (() -> Void)? = nil
        @State private var startsTalking = false
        @State private var session: PluginChatSession?

        static var selected: String? {
            CommandLine.arguments.drop { $0 != "-pluginChatDemo" }.dropFirst().first
        }

        private static let previewTarget = PairingTarget(
            origin: URL(string: "https://example.invalid") ?? URL(fileURLWithPath: "/"), clientID: "preview")

        var body: some View {
            Group {
                if let session = activeSession {
                    if state == "pill" {
                        let model = MainSessionPillPresentation(
                            status: MainSessionStatus(
                                model: "Example 4 Flash",
                                context: .init(usedTokens: 42000, maxTokens: 100000)),
                            settings: nil, isCompacting: false, isWorking: false, isOutOfReach: false, now: .now)
                        MainSessionPill(
                            isExpanded: .constant(true), roomWidth: 352, openRoom: 480,
                            openModelSettings: {}
                        )
                        .pillSurface(
                            model, work: nil, isExpanded: true, isOutOfReach: false, plugin: session, now: .now
                        )
                        .padding(.top).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                        .background(Palette.bg)
                    } else if state == "leave", demoDoor == nil {
                        LeavePluginChat(session: session, close: {}, keep: {})
                    } else {
                        PluginChatPage(
                            session: session,
                            initialAttachments: previewAttachments,
                            demoThumbnails: previewThumbnails,
                            demoStartsTalking: state == "dictating" ? $startsTalking : nil,
                            demoOpensPill: state.hasSuffix("Open")
                        )
                        .environment(demoDoor ?? OutsideThreadDoor())
                        .onAppear {
                            if let demoDoor, demoDoor.lifePath.isEmpty {
                                demoDoor.open(.plugin(.chat(session)), animated: false, zoom: .system)
                                onPushed?()
                                if state == "leave" { demoDoor.keepPages(0, in: .life) }
                            }
                            if state == "dictating" { startsTalking = true }
                        }
                    }
                }
            }
            .onAppear {
                if session == nil { session = makeSession() }
            }
        }

        private var activeSession: PluginChatSession? { session ?? makeSession() }

        private func makeSession() -> PluginChatSession? {
            let chat: PluginChat
            do { chat = try JSONDecoder().decode(PluginChat.self, from: Data(json.utf8)) } catch { return nil }
            let created = PluginChatSession(chat, target: Self.previewTarget)
            switch state {
            case "typing":
                created.draft = "Can you compare the schedule in this photo with the notes?"
            case "waitingFiles":
                created.draft = "Summarize the key dates from these two."
            case "refusedFile":
                created.draft = "Read this file for me."
                created.problem = "This chat can’t read that kind of file."
            case "stream":
                created.reply = "**The call.** You already have a full afternoon."
            default: break
            }
            return created
        }

        private var previewAttachments: [AskAttachment] {
            switch state {
            case "waitingFiles", "noPictures":
                return [
                    .demo(name: "Whiteboard.jpg", type: .jpeg, byteCount: 842_000, thumbnail: Self.samplePhoto),
                    .demo(name: "Thursday-notes.pdf", type: .pdf, byteCount: 214_500),
                ]
            case "refusedFile":
                return [
                    .demo(name: "Archive.zip", type: .zip, byteCount: 1_240_000)
                ]
            default:
                return []
            }
        }

        private var previewThumbnails: [String: UIImage] {
            ["f-img-1": Self.samplePhoto]
        }

        private static let samplePhoto: UIImage = {
            let size = CGSize(width: 240, height: 240)
            return UIGraphicsImageRenderer(size: size).image { ctx in
                UIColor(red: 0.14, green: 0.24, blue: 0.34, alpha: 1).setFill()
                ctx.fill(CGRect(origin: .zero, size: size))
                UIColor(red: 0.86, green: 0.62, blue: 0.32, alpha: 1).setFill()
                ctx.cgContext.fillEllipse(in: CGRect(x: 42, y: 42, width: 88, height: 88))
                UIColor(red: 0.94, green: 0.91, blue: 0.85, alpha: 0.9).setFill()
                ctx.fill(CGRect(x: 28, y: 158, width: 184, height: 14))
                ctx.fill(CGRect(x: 28, y: 184, width: 128, height: 14))
            }
        }()

        private var json: String {
            let flash =
                #"{"id":"example/example-4-flash","name":"Example 4 Flash","detail":"1214","family":"example/example-4-flash","takesPictures":true}"#
            let flashFastest =
                #"{"id":"example/example-4-flash:fastest","name":"Example 4 Flash","detail":"1214","variant":"Fastest","family":"example/example-4-flash","takesPictures":true}"#
            let flashCheapest =
                #"{"id":"example/example-4-flash:cheapest","name":"Example 4 Flash","detail":"1214","variant":"Cheapest","family":"example/example-4-flash","takesPictures":true}"#
            let mini =
                #"{"id":"example/example-4-mini","name":"Example 4 Mini","detail":"0901","family":"example/example-4-mini","takesPictures":false}"#
            let activeModel = state == "noPictures" ? mini : flash
            let models = [flash, flashFastest, flashCheapest, mini].joined(separator: ",")
            let ended = state == "failed" || state == "stopped" ? state : "done"
            let deletion = state == "deleting" || state == "retrying" ? "\"\(state)\"" : "null"
            let missing =
                state == "unavailable" || state == "unavailableEmpty"
                ? #""This plugin is no longer available.""# : "null"
            let isReplying = ["stream", "thinking", "lookup", "budgetThinkingOpen"].contains(state)
            let stepJSON: String =
                switch state {
                case "lookup": #"{"verb":"Looking up","what":"Thursday calendar"}"#
                default: "null"
                }
            let sentFiles =
                #"[{"id":"f-img-1","name":"Whiteboard.jpg","type":"image/jpeg","size":842000},{"id":"f-pdf-1","name":"Thursday-notes.pdf","type":"application/pdf","size":214500}]"#
            var messages = [
                #"{"id":"1","by":"owner","text":"Can I fit four hours of work into Thursday afternoon?","at":"2026-01-01T10:01:00Z","ended":"done","files":\#(sentFiles)}"#,
                #"{"id":"2","by":"model","text":"Only if you clear **two more hours**. You have:\n- a call at `15:00`\n- prep before it","at":"2026-01-01T10:02:00Z","ended":"done"}"#,
            ]
            if state != "sentFiles" {
                messages.append(
                    #"{"id":"3","by":"owner","text":"What do I cut?","at":"2026-01-01T10:03:00Z","ended":"done"}"#)
                if !isReplying {
                    let text = ended == "done" ? "The call. Send a short update instead." : ""
                    let why = state == "failed" ? #","why":"The model timed out before answering.""# : ""
                    messages.append(
                        """
                        {"id":"4","by":"model","text":"\(text)","at":"2026-01-01T10:04:00Z","ended":"\(ended)"\(why)}
                        """)
                }
            }
            if ["empty", "typing", "dictating", "waitingFiles", "refusedFile", "noPictures", "unavailableEmpty"]
                .contains(state)
            {
                messages = []
            }
            let budget =
                state.hasPrefix("budgetLow")
                ? #"{"fraction":0.02,"text":"$0.20 left"}"#
                : state.hasPrefix("budget") ? #"{"fraction":0.75,"text":"$7.50 left"}"# : "null"
            return """
                {"name":"Side chat","model":\(activeModel),"models":[\(models)],
                "switches":{"continueConversation":true,"knowsSituation":true,"accessToLife":false},
                "messages":[\(messages.joined(separator: ","))],"isReplying":\(isReplying),
                "step":\(stepJSON),"budget":\(budget),"deletion":\(deletion),"unavailable":\(missing)}
                """
        }
    }

    #Preview("Pill") { PluginChatPreview(state: "pill") }
    #Preview("Budget") { PluginChatPreview(state: "budget") }
    #Preview("Budget Open") { PluginChatPreview(state: "budgetOpen") }
    #Preview("Budget While Replying") { PluginChatPreview(state: "budgetThinkingOpen") }
    #Preview("Budget Nearly Empty") { PluginChatPreview(state: "budgetLowOpen") }
    #Preview("Empty") { PluginChatPreview(state: "empty") }
    #Preview("Typing") { PluginChatPreview(state: "typing") }
    #Preview("Dictating") { PluginChatPreview(state: "dictating") }
    #Preview("Waiting Files") { PluginChatPreview(state: "waitingFiles") }
    #Preview("Refused File") { PluginChatPreview(state: "refusedFile") }
    #Preview("No Pictures") { PluginChatPreview(state: "noPictures") }
    #Preview("Thinking") { PluginChatPreview(state: "thinking") }
    #Preview("Lookup") { PluginChatPreview(state: "lookup") }
    #Preview("Answer") { PluginChatPreview(state: "answer") }
    #Preview("Replying") { PluginChatPreview(state: "stream") }
    #Preview("Leave") { PluginChatPreview(state: "leave") }
    #Preview("Unavailable") { PluginChatPreview(state: "unavailable") }
    #Preview("Deleting") { PluginChatPreview(state: "deleting") }
    #Preview("Retrying") { PluginChatPreview(state: "retrying") }
    #Preview("Failed") { PluginChatPreview(state: "failed") }
    #Preview("Stopped") { PluginChatPreview(state: "stopped") }
#endif
