import LifeNavigation
import LifeTransport
import LifeUI
import SwiftUI

struct PluginChatPage: View {
    @Bindable var session: PluginChatSession
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var phase
    @Environment(\.layoutDirection) private var direction
    @FocusState private var focused: Bool
    @State private var answerRoom = AnswerRoomViewport()
    @State private var position = ScrollPosition(idType: String.self)
    @ScaledMetric(relativeTo: .body) private var sentEndInset = Metrics.sentEndInset
    private var chat: PluginChat { session.chat }

    var body: some View {
        GeometryReader { bounds in
            ScrollView {
                if session.showsDeletion {
                    Text(
                        chat.deletion == "retrying"
                            ? "Couldn’t finish deleting this chat. Life will try again." : "Deleting…"
                    )
                    .multilineTextAlignment(.center).padding()
                } else if session.sending && chat.messages.isEmpty && !chat.isReplying {
                    Spinner().accessibilityLabel("Sending")
                } else if chat.messages.isEmpty && !chat.isReplying {
                    if let reason = chat.unavailable {
                        Text(verbatim: reason).foregroundStyle(Palette.muted)
                            .multilineTextAlignment(.center).padding()
                    } else {
                        switches
                    }
                } else {
                    transcript
                }
            }
            .defaultScrollAnchor(chat.asksBeforeLeaving ? .bottom : .center, for: .alignment)
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(chat.isReplying ? .top : .bottom, for: .sizeChanges)
            .scrollPosition($position)
            .onScrollGeometryChange(for: CGFloat.self) {
                max(0, $0.containerSize.height)
            } action: { _, height in
                if answerRoom.height != height { answerRoom.height = height }
            }
            .onChange(of: chat.messages.last(where: { $0.by == "owner" })?.id) { _, id in
                guard id != nil else { return }
                Motion.animate(Motion.standard) { position.scrollTo(edge: .bottom) }
            }
            .scrollDismissesKeyboard(.interactively)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(.rect)
            .simultaneousGesture(
                DragGesture(minimumDistance: 24).onEnded { drag in
                    let right = direction == .leftToRight
                    let edge = right ? drag.startLocation.x : bounds.size.width - drag.startLocation.x
                    let travel = right ? drag.translation.width : -drag.translation.width
                    if edge < Metrics.tapTarget && travel > max(60, abs(drag.translation.height)) { back() }
                })
        }
        .background(Palette.bg)
        .foregroundStyle(Palette.fg)
        .toolbar(.hidden, for: .navigationBar)
        .navigationBarBackButtonHidden()
        .safeAreaBar(edge: .top) { header }
        .safeAreaBar(edge: .bottom) { footer }
        .task(id: phase == .active ? session.revision : nil) {
            if phase == .active { await session.follow() }
        }
        .onChange(of: session.gone) { _, gone in
            if gone, case .pluginChat(let top) = door.lifePath.last?.what, top === session { back() }
        }
        .accessibilityAction(.escape, back)
    }

    private func back() {
        focused = false
        door.keepPages(max(0, door.lifePath.count - 1), in: .life)
    }

    private var header: some View {
        ZStack {
            Menu {
                Picker(
                    "Model",
                    selection: Binding(
                        get: { chat.model.id },
                        set: { if $0 != chat.model.id { session.perform(.model($0)) } }
                    )
                ) {
                    ForEach(chat.models) { model in Text(model.name).tag(model.id) }
                }
            } label: {
                Text(chat.model.name).font(.lineStrong).foregroundStyle(Palette.fg)
                    .padding(.horizontal, Metrics.Spacing.l)
                    .frame(minHeight: MainSessionPill.height)
                    .glassEffect(.bar.interactive(), in: .capsule)
                    .frame(minHeight: Metrics.tapTarget)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Change model")
            .accessibilityValue(chat.model.name)
            .disabled(!chat.canSend || session.busy || session.showsDeletion || chat.models.isEmpty)
            .padding(.horizontal, Metrics.tapTarget + Metrics.Spacing.s)
            HStack {
                Button(action: back) {
                    Glyph(.back).foregroundStyle(Palette.fg)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).contentShape(.circle)
                }
                .buttonStyle(.plain)
                .glassEffect(.bar.interactive(), in: .circle)
                .accessibilityLabel("Back")
                .keyboardShortcut("[", modifiers: .command)
                Spacer()
            }
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .padding(.vertical, Metrics.Spacing.s)
    }

    private var switches: some View {
        VStack(spacing: Metrics.Spacing.m) {
            Toggle("Continue our conversation", isOn: $session.switches.continueConversation)
            Toggle("Knows my situation", isOn: $session.switches.knowsSituation)
                .disabled(chat.switches.accessToLife)
            Toggle("Access to Life", isOn: $session.switches.accessToLife)
        }
        .toggleStyle(.switch).tint(Palette.ok)
        .font(.ownerMessage)
        .disabled(session.busy || chat.unavailable != nil)
        .frame(maxWidth: 430).padding(Metrics.Spacing.l)
    }

    private var transcript: some View {
        let lastOwnerID = chat.messages.last(where: { $0.by == "owner" })?.id
        return AnswerRoomContainer(viewport: answerRoom, sentEndInset: sentEndInset) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                ForEach(chat.messages) { message in
                    if message.by == "owner" {
                        VStack(alignment: .trailing, spacing: 0) {
                            ThreadTurnQuestion(words: message.text).environment(\.fillAsk, nil)
                                .frame(maxWidth: .infinity, alignment: .trailing)
                            if message.id == lastOwnerID {
                                Color.clear.frame(height: 0)
                                    .alignmentGuide(.sentBubbleEnd) { $0[.bottom] }
                            }
                        }
                    } else {
                        if !message.text.isEmpty {
                            MarkdownView(text: message.text, isAnswer: true, allowsLinks: false)
                                .environment(\.openURL, OpenURLAction { _ in .discarded })
                        }
                        if message.ended == "failed" || message.ended == "stopped" {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                                Text(message.ended == "failed" ? "The reply failed." : "Reply stopped.")
                                if let why = message.why { Text(verbatim: why) }
                                if message.id == chat.messages.last?.id, let text = chat.retryText {
                                    Button("Try again") { session.send(text) }
                                        .buttonStyle(.pill(.quiet, size: .compact, isCompactWidth: true))
                                        .disabled(session.busy)
                                }
                            }.font(.line).foregroundStyle(Palette.muted)
                        }
                    }
                }
                if chat.isReplying {
                    if session.reply.isEmpty {
                        Spinner().accessibilityLabel("Replying")
                    } else {
                        MarkdownView(text: session.reply, isAnswer: true, isLive: true, allowsLinks: false)
                            .environment(\.openURL, OpenURLAction { _ in .discarded })
                            .disabled(true)
                            .allowsHitTesting(false)
                    }
                }
            }
            .font(.ownerMessage)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Metrics.Spacing.l).readingWidth()
        }
    }

    private var footer: some View {
        VStack(spacing: Metrics.Spacing.s) {
            if let problem = session.problem {
                Text(verbatim: problem).foregroundStyle(Palette.flag)
            } else if session.reconnecting {
                Text("Reconnecting…").foregroundStyle(Palette.muted)
            }
            if !session.showsDeletion {
                if let reason = chat.unavailable {
                    if !chat.messages.isEmpty || chat.isReplying {
                        Text(verbatim: reason).foregroundStyle(Palette.muted)
                    }
                } else {
                    ComposerGlass {
                        HStack(spacing: Metrics.Spacing.s) {
                            DictationField(
                                prompt: chat.composerPrompt, text: $session.draft, axis: .vertical,
                                focused: $focused, typingOnly: true
                            )
                            .composerReturn(isSearch: false) { session.send(session.draft) }
                            if chat.isReplying {
                                Button("Stop") { session.perform(.stop) }
                                    .buttonStyle(.pill(.quiet, size: .compact, isCompactWidth: true))
                                    .disabled(session.busy)
                            } else if session.busy || session.sending {
                                Spinner().accessibilityLabel(session.sending ? "Sending" : "Working")
                            } else if !session.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                Button {
                                    session.send(session.draft)
                                } label: {
                                    Glyph(.send).foregroundStyle(Palette.on)
                                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                                        .background(Palette.fg, in: .circle)
                                }.buttonStyle(.plain).accessibilityLabel("Send")
                            }
                        }.composerGlassRow()
                    }
                }
            }
        }
        .font(.line).multilineTextAlignment(.leading)
        .composerBarInsets(sideBar: nil, isKeyboardUp: focused)
    }
}

struct LeavePluginChat: View {
    let session: PluginChatSession
    let close: () -> Void
    let keep: () -> Void

    var body: some View {
        ScrollView {
            VStack(spacing: Metrics.Spacing.m) {
                Text("Delete this chat?").font(.bodyStrong).foregroundStyle(Palette.fg)
                    .padding(.vertical, Metrics.Spacing.s)
                Button(role: .destructive) {
                    close()
                    session.perform(.delete)
                } label: {
                    Text("Delete").foregroundStyle(Palette.flag)
                }.disabled(session.busy || !session.asksBeforeLeaving)
                Button("Keep") {
                    close(); keep()
                }
            }
            .buttonStyle(.pill(.quiet, size: .row))
            .padding(Metrics.Spacing.l)
        }
        .scrollBounceBehavior(.basedOnSize)
        .fittedSheet()
    }
}
