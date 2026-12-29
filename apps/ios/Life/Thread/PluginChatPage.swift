import LifeNavigation
import LifeThreadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI
import UIKit

struct PluginChatPage: View {
    @Bindable var session: PluginChatSession
    var initialAttachments: [AskAttachment] = []
    var demoThumbnails: [String: UIImage] = [:]
    var demoStartsTalking: Binding<Bool>?
    var demoOpensPill = false

    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life
    @Environment(\.designCatalog) private var catalog
    @Environment(\.readingWidth) private var readingWidth
    @Environment(\.scenePhase) private var phase
    @Environment(\.layoutDirection) private var direction
    @Environment(\.phoneLayout) private var phoneLayout
    @Environment(\.systemRailEdge) private var rail
    @Environment(\.softwareKeyboardUp) private var isKeyboardUp
    @FocusState private var focused: Bool
    @State private var ownerID = UUID()
    @State private var attachments: [AskAttachment] = []
    @State private var inFlightAttachments: [AskAttachment] = []
    @State private var thumbnails: [String: UIImage] = [:]
    @State private var didSeedAttachments = false
    @State private var pageWidth: CGFloat = 0
    @State private var answerRoom = AnswerRoomViewport()
    @State private var position = ScrollPosition(idType: String.self)
    @ScaledMetric(relativeTo: .body) private var sentEndInset = Metrics.sentEndInset
    private var chat: PluginChat { session.chat }
    /// What the pill opens to. Without it the pill is the model menu itself.
    private var budget: PluginChat.Budget? { session.showsDeletion ? nil : chat.budget }
    private var hasTrailingSideBar: Bool { phoneLayout == .foldedDuo && rail == .trailing }
    private var maxColumnWidth: CGFloat {
        readingWidth.isFinite ? max(0, readingWidth - Metrics.Spacing.l * 2) : .infinity
    }

    private static let noPicturesNoticeID = UUID()
    private static let problemNoticeID = UUID()

    private var hasBlockedPicture: Bool {
        !chat.model.takesPictures && attachments.contains(where: \.isImage)
    }

    private var canSendNow: Bool {
        chat.canSend && !session.busy && !session.sending && !session.showsDeletion && !hasBlockedPicture
            && !life.isOutOfReach
    }

    private var composerNotice: PendantNotice? {
        if hasBlockedPicture {
            return PendantNotice(
                id: Self.noPicturesNoticeID,
                tone: .warning,
                title: "\(chat.model.name) doesn’t take pictures",
                subtitle: "Remove the picture or pick another model.",
                dismiss: nil
            )
        }
        if let problem = session.problem {
            return PendantNotice(
                id: Self.problemNoticeID,
                tone: .warning,
                title: problem,
                subtitle: nil,
                dismiss: { session.problem = nil }
            )
        }
        return nil
    }

    private func waitStage(default fallback: LiveAnswer.Stage) -> LiveAnswer.Stage {
        if life.isOutOfReach { return .offline }
        if session.reconnecting { return .reconnecting }
        return fallback
    }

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
                    StepsLine(stage: waitStage(default: .sending))
                        .padding(Metrics.Spacing.l).readingWidth()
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
            .scrollEdgeEffectStyle(.soft, for: .vertical)
            .contentMargins(.leading, catalog.number("thread.gutter"), for: .scrollContent)
            .contentMargins(
                .trailing, hasTrailingSideBar ? Metrics.Spacing.xs : catalog.number("thread.gutter"),
                for: .scrollContent
            )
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
        .onGeometryChange(for: CGFloat.self) {
            $0.size.width
        } action: {
            pageWidth = $0
        }
        .overlay(alignment: .top) { budgetPill }
        .onChange(of: budget == nil) { _, isMissing in
            if isMissing { door.isPluginChatPillOpen = false }
        }
        .onChange(of: door.isPluginChatPillOpen) { _, isOpen in
            if isOpen { focused = false }
        }
        .onDisappear { door.isPluginChatPillOpen = false }
        .onAppear {
            if demoOpensPill { door.isPluginChatPillOpen = true }
            if !didSeedAttachments {
                didSeedAttachments = true
                if !initialAttachments.isEmpty { attachments = initialAttachments }
                if !demoThumbnails.isEmpty { thumbnails = demoThumbnails }
            }
            session.onClearLocal = {
                attachments.forEach { $0.upload.dropFile() }
                inFlightAttachments.forEach { $0.upload.dropFile() }
                attachments = []
                inFlightAttachments = []
                thumbnails = [:]
            }
        }
        .task(id: phase == .active ? session.revision : nil) {
            if phase == .active { await session.follow() }
        }
        .onChange(of: session.gone) { _, gone in
            if gone, case .pluginChat(let top) = door.lifePath.last?.what, top === session { back() }
        }
        .accessibilityAction(.escape) {
            guard door.isPluginChatPillOpen else { return back() }
            Motion.animate(Motion.toast) { door.isPluginChatPillOpen = false }
        }
    }

    private func back() {
        focused = false
        door.keepPages(max(0, door.lifePath.count - 1), in: .life)
    }

    private func send(_ words: String, input: MainSessionRequest.Input = .typed) {
        guard canSendNow else {
            if input == .dictated, !words.isEmpty, session.draft != words {
                session.draft = words
            }
            return
        }
        let pending = attachments
        let sentIDs = Set(pending.map(\.id))
        let outbound = pending.compactMap(\.outboundFile)
        inFlightAttachments = pending
        attachments = []
        session.send(
            words,
            files: outbound,
            onRestore: {
                attachments = inFlightAttachments + attachments
                inFlightAttachments = []
            },
            onDrop: {
                inFlightAttachments.forEach { $0.upload.dropFile() }
                inFlightAttachments = []
                attachments.removeAll { item in
                    guard sentIDs.contains(item.id) else { return false }
                    item.upload.dropFile()
                    return true
                }
            }
        )
    }

    private func loadThumbnail(for file: ThreadFile) async -> UIImage? {
        if let cached = thumbnails[file.id] { return cached }
        guard let tempURL = await session.readFile(file.id) else { return nil }
        defer { do { try FileManager.default.removeItem(at: tempURL) } catch {} }
        guard
            let image = await ImageDecoding.image(
                at: tempURL, maxPixels: Int(Metrics.attachTile * Metrics.Attachment.sentThumbMultiplier))
        else { return nil }
        thumbnails[file.id] = image
        return image
    }

    @ViewBuilder private var budgetPill: some View {
        if let budget {
            @Bindable var door = door
            let isOpen = door.isPluginChatPillOpen
            ZStack(alignment: .top) {
                OpeningPillDismissal(isExpanded: $door.isPluginChatPillOpen, label: "Dismiss budget details")
                VStack(spacing: isOpen ? Metrics.Spacing.m : Metrics.Spacing.zero) {
                    Button {
                        Haptics.play(.selection)
                        Motion.animate(Motion.toast) { door.isPluginChatPillOpen.toggle() }
                    } label: {
                        closedPill.frame(maxWidth: isOpen ? .infinity : nil).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(chat.model.voiceOverLabel)
                    .accessibilityHint(isOpen ? "Closes these details" : "Shows your budget and Change model")
                    .accessibilityIdentifier("plugin-chat-model-pill")

                    if isOpen {
                        VStack(spacing: Metrics.Spacing.m) {
                            BudgetRow(budget: budget)
                            Menu {
                                modelChoices
                            } label: {
                                HStack(spacing: Metrics.Spacing.s) {
                                    Glyph(.switchModel, size: 15)
                                    Text("Change model").font(.lineStrong)
                                }
                                .foregroundStyle(Palette.fg)
                                .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                                .pillFill(Palette.tint)
                                .contentShape(.capsule)
                            }
                            // The system dims a menu that is off.
                            .buttonStyle(.plain)
                            .disabled(!canChangeModel)
                            .accessibilityIdentifier("plugin-chat-change-model")
                        }
                        .padding(.horizontal, Metrics.Spacing.l)
                        .padding(.bottom, Metrics.Spacing.l)
                        .appears(.opacity.combined(with: .scale(scale: 0.96, anchor: .top)))
                    }
                }
                .padding(.top, isOpen ? Metrics.Spacing.s : Metrics.Spacing.zero)
                .openingPillGlass(isExpanded: isOpen, roomWidth: pageWidth)
                // One slot, as tall as Back beside it: closed, the pill is centred in it.
                .frame(minHeight: Metrics.tapTarget)
                .padding(.top, Metrics.Spacing.s)
            }
        }
    }

    private var canChangeModel: Bool {
        chat.canSend && !session.busy && !session.showsDeletion && !chat.models.isEmpty
    }

    private var modelRow: some View {
        ModelPillRow(
            title: chat.model.name, detail: chat.model.pillDetail, hidesDetailAtAccessibilitySizes: true)
    }

    private var closedPill: some View {
        modelRow
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(minHeight: MainSessionPill.height)
    }

    @ViewBuilder private var modelChoices: some View {
        let variants = chat.selectedFamilyVariants
        Section {
            ForEach(chat.modelFamilies) { family in
                Toggle(
                    isOn: Binding(
                        get: { family.family == chat.model.family },
                        set: { isOn in
                            if isOn, family.targetID != chat.model.id {
                                session.perform(.model(family.targetID))
                            }
                        }
                    )
                ) {
                    Text(family.title)
                    if let subtitle = family.subtitle { Text(subtitle) }
                }
            }
        }
        if variants.count > 1 || variants.contains(where: { $0.variant != nil }) {
            Section {
                Picker(
                    "Variant",
                    selection: Binding(
                        get: { chat.model.id },
                        set: { if $0 != chat.model.id { session.perform(.model($0)) } }
                    )
                ) {
                    ForEach(variants) { variant in
                        Text(variant.variantLabel).tag(variant.id)
                    }
                }
            }
        }
    }

    private var header: some View {
        ZStack {
            Group {
                if budget == nil {
                    Menu {
                        modelChoices
                    } label: {
                        closedPill.glassEffect(.bar.interactive(), in: .capsule)
                            .frame(minHeight: Metrics.tapTarget)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Change model")
                    .accessibilityValue(chat.model.voiceOverLabel)
                    .accessibilityIdentifier("plugin-chat-model-pill")
                    .disabled(!canChangeModel)
                } else {
                    // `budgetPill` lies here; this keeps its room in the bar.
                    closedPill.hidden()
                }
            }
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
                PageAgentsPill(compact: true)
                    .frame(maxWidth: Metrics.tapTarget)
                    .clipped()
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
                            ThreadTurnQuestion(
                                words: message.text,
                                files: message.files ?? [],
                                fileSource: .pluginChat { await loadThumbnail(for: $0) }
                            )
                            .environment(\.fillAsk, nil)
                            .frame(maxWidth: .infinity, alignment: .trailing)
                            if message.id == lastOwnerID {
                                SentBubbleEndAnchor()
                            }
                        }
                    } else {
                        if !message.text.isEmpty {
                            MarkdownView(text: message.text, isAnswer: true, allowsLinks: false)
                                .environment(\.openURL, OpenURLAction { _ in .discarded })
                        }
                        if message.ended == "failed" || message.ended == "stopped" {
                            let fallback = message.ended == "failed" ? "The reply failed." : "Reply stopped."
                            let reason = message.why?.trimmingCharacters(in: .whitespacesAndNewlines)
                            let canRetry = message.id == chat.messages.last?.id && chat.retryMessage != nil
                            AnswerFailureWell(
                                message: (reason?.isEmpty == false ? reason : nil) ?? fallback,
                                retry: canRetry ? { session.retry() } : nil,
                                retryDisabled: session.busy || session.sending
                            )
                        }
                    }
                }
                if chat.isReplying {
                    if session.reply.isEmpty {
                        StepsLine(
                            verb: chat.step?.verb,
                            what: chat.step?.what ?? "",
                            stage: waitStage(default: .thinking)
                        )
                    } else {
                        MarkdownView(text: session.reply, isAnswer: true, isLive: true, allowsLinks: false)
                            .environment(\.openURL, OpenURLAction { _ in .discarded })
                            .disabled(true)
                            .allowsHitTesting(false)
                    }
                } else if session.sending {
                    StepsLine(stage: waitStage(default: .sending))
                }
            }
            .font(.ownerMessage)
            .frame(maxWidth: maxColumnWidth, alignment: .leading)
            .frame(maxWidth: .infinity)
            .padding(.vertical, catalog.number("thread.gutter"))
        }
    }

    private var footer: some View {
        VStack(spacing: Metrics.Spacing.s) {
            if !chat.isReplying && !session.sending && (session.reconnecting || life.isOutOfReach) {
                StepsLine(stage: life.isOutOfReach ? .offline : .reconnecting)
                    .padding(.horizontal, Metrics.Spacing.xs)
            }
            if !session.showsDeletion {
                if let reason = chat.unavailable {
                    if !chat.messages.isEmpty || chat.isReplying {
                        Text(verbatim: reason).foregroundStyle(Palette.muted)
                    }
                } else {
                    AskField(
                        owner: .pluginChat(ownerID),
                        text: $session.draft,
                        attachments: $attachments,
                        canAttach: true,
                        canCaptureScreen: false,
                        uploadsAttachments: false,
                        resetSuffix: "\(session.resetCount)",
                        startsTalking: demoStartsTalking,
                        isWorking: chat.isReplying || session.sending,
                        isFocused: $focused,
                        contextPrompt: (chat.isReplying || session.sending) ? "Message" : chat.composerPrompt,
                        pendantNotice: composerNotice,
                        send: { words, input in send(words, input: input) },
                        stop: { session.stop() },
                        isSendReady: canSendNow
                    )
                }
            }
        }
        .font(.line).multilineTextAlignment(.leading)
        .composerBarInsets(sideBar: phoneLayout == .foldedDuo ? rail : nil, isKeyboardUp: isKeyboardUp)
    }
}

/// What is left with the plugin's host: the words, and the bar that drains.
private struct BudgetRow: View {
    let budget: PluginChat.Budget

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.s) {
                Text("Budget")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                Spacer(minLength: Metrics.Spacing.s)
                Text(budget.text)
                    .font(.lineStrong)
                    .monospacedDigit()
                    .foregroundStyle(Palette.fg)
                    .multilineTextAlignment(.trailing)
            }
            ProgressBar(value: budget.fraction)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Budget, \(budget.text)")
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

/// Shared quiet failure well used by `ThreadView` and `PluginChatPage` for failed or stopped answers.
struct AnswerFailureWell: View {
    let message: String
    var retry: (() -> Void)?
    var retryDisabled = false
    var onShown: (() -> Void)?

    var body: some View {
        HStack(alignment: .center, spacing: Metrics.Spacing.s) {
            Glyph(.alert, size: 14)
                .foregroundStyle(Palette.muted)
            Text(message)
                .font(.line)
                .foregroundStyle(Palette.muted)
            if let retry {
                Spacer(minLength: Metrics.Spacing.xs)
                QuietChip("Try again", action: retry)
                    .disabled(retryDisabled)
                    .onAppear { onShown?() }
                    .fixedSize()
            }
        }
        .padding(.horizontal, Metrics.Spacing.m)
        .padding(.vertical, Metrics.Spacing.s)
        .background(
            Palette.fg.opacity(Metrics.Opacity.well), in: .rect(cornerRadius: Metrics.Radius.block))
    }
}
