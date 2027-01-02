import CaptureTypes
import Glance
import Incidents
import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import ServerAPI
import SwiftUI

struct EntryView: View {
    let life: LifeStore
    let entry: ThreadEntry
    let thread: LifeThread
    let isLatestAsk: Bool
    let isLatest: Bool
    let actions: BlockActions
    var suppressesWorkingLine = false
    var isStopping = false
    var voiceCandidate: OwnerVoiceCandidate?
    var isVoiceConfirmed = false
    var onVoiceConfirmFinished: ((OwnerVoiceRecovery.ConfirmState) -> Void)?
    private static let reactions = Reaction.rating.map(\.rawValue)

    /// Interactive dynamic blocks (questions / yes-no buttons / item cards / settings) that render below Copy/Reply/Share.
    private static func isDynamicActionItem(_ item: AnswerView.Item) -> Bool {
        guard case .block(let block) = item else { return false }
        switch block {
        case .questions, .items, .settings: return true
        default: return false
        }
    }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.designCatalog) private var catalog
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?
    @State private var zoomScope = UUID()
    /// Life worked on it while it was on the screen: its answer arrives, part after part.
    @State private var wasLive = false
    /// Its words streamed in on screen: the settled answer takes their place without arriving again.
    @State private var wasStreamed = false
    /// Why the sign-in step he tapped didn't open on his computer.
    @State private var stepFailure: String?
    /// Handed work kinds currently being stopped from this entry's under-way rows.
    @State private var undoingHanded: Set<ThreadWireEntry.Handed.Kind> = []
    /// Why stopping one handed work kind failed.
    @State private var handedFailure: [ThreadWireEntry.Handed.Kind: String] = [:]

    private var handedItems: [ThreadWireEntry.Handed] { (entry.handed ?? []).filter { $0.presentation != nil } }
    private var hasRunningHanded: Bool {
        handedItems.contains { ($0.matter != nil && $0.presentation == .underWay) || $0.waitUntil != nil }
    }
    private var handedRows: some View {
        ForEach(Array(handedItems.enumerated()), id: \.offset) { offset, work in handedRow(work, offset: offset) }
    }

    @ViewBuilder
    private func handedRow(_ work: ThreadWireEntry.Handed, offset: Int) -> some View {
        if let presentation = work.presentation(at: reachability.now()) {
            let isUndoing = undoingHanded.contains(work.kind)
            let canUndo = presentation == .underWay && entry.entry != nil && work.kind != .unknown
            if work.matter == nil, presentation == .underWay || presentation == .assigned {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                        StepsLine(verb: work.title, what: "", stage: .thinking)
                        if canUndo {
                            Button(isUndoing ? UICopy.undoing : GlanceCopy.undo) { stopHanded(work) }
                                .buttonStyle(.pill(.quiet, size: .compact, isBusy: isUndoing, isCompactWidth: true))
                                .disabled(isUndoing)
                                .layoutPriority(1)
                        }
                    }
                    if let failure = handedFailure[work.kind] {
                        SettingsFailure(text: failure)
                    }
                }
                .appears(Motion.fade)
            } else {
                let style: (state: ItemState, line: String?) =
                    switch presentation {
                    case .underWay: (.underWay(progress: line(of: work).0, estimate: line(of: work).1), nil)
                    case .assigned: (.queued, "Starting soon")
                    case .waiting(let label): (.queued, label)
                    case .waitingOnSomeone(let label): (.waitingOnSomeone, label)
                    case .settled(let label): (.settled, label)
                    case .stopped(let outcome): (.undone(outcome), nil)
                    case .status(let label): (.needsYou, label)
                    }
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    ThreadItemRow(
                        title: work.title, state: style.state, icon: icon(of: work),
                        face: work.provider.map { .provider($0) }, line: style.line,
                        canFold: false, isInteractive: work.matter != nil,
                        trailingAction: canUndo
                            ? (isUndoing ? UICopy.undoing : GlanceCopy.undo, isUndoing, { stopHanded(work) }) : nil,
                        flashesOnChange: false, toggle: { open(work, from: offset) }, detail: { EmptyView() }
                    ).pageZoomSource(zoomID(zoomScope, "\(offset)"))
                    if let failure = handedFailure[work.kind] {
                        SettingsFailure(text: failure)
                    }
                }
            }
        }
    }

    private func stopHanded(_ work: ThreadWireEntry.Handed) {
        guard !undoingHanded.contains(work.kind) else { return }
        undoingHanded.insert(work.kind)
        handedFailure.removeValue(forKey: work.kind)
        Task {
            let why = await thread.stopHanded(entry.id, kind: work.kind)
            undoingHanded.remove(work.kind)
            if let why { handedFailure[work.kind] = why }
        }
    }

    private func line(of work: ThreadWireEntry.Handed) -> (Double, String?) {
        guard let ms = work.estimateMs, let since = work.since else { return (0, nil) }
        let left = Double(ms) / 1000 - reachability.now().timeIntervalSince(since)
        let minutes = Int((max(left, Metrics.handedLeastSeconds) / 60).rounded(.up))
        let progress = min(max(1 - left / (Double(ms) / 1000), 0), Metrics.handedPieMost)
        return (progress, progress < 0.1 ? "About \(minutes) min" : "About \(minutes) min left")
    }

    private func open(_ work: ThreadWireEntry.Handed, from offset: Int) {
        guard let matter = work.matter else { return }
        door?.open(
            .matter(
                MatterPresentation(
                    matterId: matter, title: nil, origin: reachability.pairedOrigin?.absoluteString,
                    client: reachability.pairedClientID, pairing: cards.pairing)),
            zoom: .from(zoomID(zoomScope, "\(offset)")))
    }

    private func icon(of work: ThreadWireEntry.Handed) -> Glyph.Mark {
        switch work.kind {
        case .booking: .calendar
        case .lookup, .research: .pin
        case .reply, .redraft: .bubble
        case .other, .project, .unknown: .doc
        }
    }

    /// Maps live-streaming parts or settled answer parts into one stable `AnswerView.Item` sequence so visuals keep
    /// their exact SwiftUI identity (and `WKWebView` instance) from `block_loading` through settlement.
    private func answerItems(live: LiveAnswer?) -> [AnswerView.Item] {
        if let live {
            return live.parts.enumerated().compactMap { offset, part in
                let isCurrentGeneration = offset >= live.currentGenerationStart
                switch part {
                case .words(let text):
                    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                    // Words something follows are finished: drawn as they settle, so what is under them never moves again.
                    return trimmed.isEmpty
                        ? nil : .markdown(trimmed, isLive: offset == live.parts.count - 1)
                case .visualLoading(let partialHTML):
                    return .visual(.loading(partialHTML: partialHTML), isCurrentGeneration: isCurrentGeneration)
                case .block(.visual(let visual)):
                    return .visual(.ready(visual), isCurrentGeneration: isCurrentGeneration)
                case .block(let block):
                    return .block(block)
                }
            }
        }
        if entry.answer != nil {
            return thread.parts(of: entry).map(AnswerView.Item.from)
        }
        return []
    }

    var body: some View {
        // Read here, not by the thread: `live` changes only as an ask starts or ends, and a streamed word changes this
        // entry's own `LiveAnswer`, so it redraws this turn alone.
        let live = thread.live[entry.id]
        // A ring he answered or stopped, or one set again, folds into its row, its words with it.
        let isFolded = entry.reminder.map { [.done, .later, .stopped, .set].contains($0.state) } == true
        let items = isFolded ? [] : answerItems(live: live)
        let direct = live == nil ? entry.peerDirect.map(DirectAnswer.init) : nil
        // His next message took over, so nothing more is written here. `live` first: a settled row never follows the activity.
        let isPassed = live.map { !$0.parts.contains(where: \.isVisual) && thread.activityID != entry.id } ?? false
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if live == nil, let receipt = entry.memoryReceipt, !receipt.isEmpty {
                ThreadView.writeReceiptRow(receipt)
            }
            if let direct {
                DirectAnswerRow(answer: direct, at: entry.at)
            } else if live == nil, let hostUpdate = entry.hostUpdate {
                HostUpdateThreadRow(target: hostUpdate.target)
            } else if !items.isEmpty {
                // Separate trailing interactive blocks (questions / yes-no buttons / item cards / settings) so Copy,
                // Reply, and Share always sit directly under the prose answer, with breathing room above dynamic UI.
                let splitIndex = items.lastIndex(where: { !Self.isDynamicActionItem($0) }).map { $0 + 1 } ?? 0
                let contentItems = Array(items.prefix(splitIndex))
                let dynamicItems = Array(items.dropFirst(splitIndex))
                if !contentItems.isEmpty {
                    AnswerWithActions(
                        entry: entry, isSettled: live == nil,
                        keepsRoom: isPassed,
                        parts: live == nil ? thread.parts(of: entry) : isPassed ? [.markdown("")] : []
                    ) {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                            AnswerView(
                                items: contentItems,
                                actions: live == nil ? actions : BlockActions(),
                                arrives: live == nil && wasLive && !wasStreamed,
                                allowsVisual: true
                            )
                            // A long press selects his words in place; his reaction is in the selection's menu.
                            .selectionMenu { _ in
                                guard live == nil else { return [] }
                                return [
                                    UIMenu(
                                        title: "React", options: .displayInline,
                                        children: Self.reactions.map { e in
                                            UIAction(title: e) { _ in react(e) }
                                        })
                                ]
                            }
                            if live == nil, entry.voiceExchange != nil {
                                ThreadView.VoiceExchangeLine()
                            }
                        }
                    }
                }
                if !dynamicItems.isEmpty {
                    AnswerView(
                        items: dynamicItems,
                        actions: live == nil ? actions : BlockActions(),
                        arrives: live == nil && wasLive && !wasStreamed,
                        allowsVisual: true
                    )
                    .padding(.top, contentItems.isEmpty ? 0 : Metrics.Spacing.s)
                }
            }
            if isStopping {
                StepsLine(verb: "Stopping…").appears(Motion.fade)
            } else if let live {
                let hidesWorking = suppressesWorkingLine && !live.hasStreamedContent
                let showsThinking = thread.activityID == entry.id && !live.isVisualLoading && !hidesWorking
                let showsConnectionIssue = (live.stage == .reconnecting || live.stage == .offline) && !hidesWorking
                if showsThinking {
                    WorkingLine(
                        entry: entry, thread: thread,
                        line: StepsLine(
                            verb: live.step?.verb ?? (entry.pressId == nil ? nil : PressCopy.processing),
                            what: live.step?.what ?? "",
                            stage: entry.pressId != nil && live.stage == .sending ? .thinking : live.stage,
                            isCompacting: thread.isCompacting)
                    )
                    .comesAfter(words: live.words.reduce(0) { $0 + $1.utf8.count })
                    .appears(Motion.fade)
                }
                InlineFaceIDRow(live: live)
                if showsConnectionIssue && !showsThinking {
                    StepsLine(verb: live.step?.verb, what: live.step?.what ?? "", stage: live.stage)
                        .appears(Motion.fade)
                }
            } else {
                if entry.answer != nil {
                    if let reminder = entry.reminder, isFolded || reminder.state == .waiting {
                        ReminderRows(reminders: [reminder], thread: thread, isAlone: true)
                    }
                    if let reminders = entry.reminders, !reminders.isEmpty {
                        ReminderRows(reminders: reminders, thread: thread, isLatest: isLatest)
                    }
                    if let mine = entry.ownerReaction.flatMap(Reaction.init(rawValue:)) { ReactionMark(reaction: mine) }
                } else if entry.phase == .failed {
                    let isCalmDismissal =
                        entry.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        && HeyLifePresentation.isCalmWakeDismissal(entry.failure)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                        if isCalmDismissal {
                            HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                                Glyph(.info, size: 14)
                                    .foregroundStyle(Palette.muted)
                                Text(entry.failure)
                                    .font(.line)
                                    .foregroundStyle(Palette.muted)
                            }
                            .padding(.horizontal, Metrics.Spacing.m)
                            .padding(.vertical, Metrics.Spacing.s)
                            .background(
                                Palette.fg.opacity(Metrics.Opacity.well), in: .rect(cornerRadius: Metrics.Radius.block))
                        } else if OwnerVoiceRecovery.isNoVoiceProfileMessage(entry.failure) {
                            Text(entry.failure)
                                .font(.threadSecondary)
                                .foregroundStyle(Palette.fg)
                        } else if isVoiceConfirmed {
                            Text(OwnerVoiceRecovery.refusalMessage)
                                .font(.threadSecondary)
                                .foregroundStyle(Palette.fg)
                            OwnerVoiceAddedLine(
                                topPadding: Metrics.Spacing.m,
                                accessibilityPrefix: "ownerVoice.refusal"
                            )
                        } else if let voiceCandidate {
                            Text(OwnerVoiceRecovery.refusalMessage)
                                .font(.threadSecondary)
                                .foregroundStyle(Palette.fg)
                            OwnerVoiceConfirmControl(
                                candidate: voiceCandidate,
                                actionLabel: OwnerVoiceRecovery.actionLabel,
                                topPadding: Metrics.Spacing.m,
                                accessibilityPrefix: "ownerVoice.refusal",
                                confirmAction: { [thread, id = entry.id] clip in
                                    try await thread.confirmVoice(id, start: clip.start, end: clip.end)
                                },
                                onConfirmFinished: onVoiceConfirmFinished
                            )
                        } else if entry.spoken?.turn != nil {
                            Text(OwnerVoiceRecovery.refusalMessage)
                                .font(.threadSecondary)
                                .foregroundStyle(Palette.fg)
                        } else {
                            let canRetry =
                                isLatestAsk && !entry.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                && entry.canAskAgain && entry.failureAction == nil
                            AnswerFailureWell(
                                message: entry.failure,
                                retry: canRetry
                                    ? {
                                        life.reportUiFailure("ask_life", action: "retry")
                                        let screen = cards.threadScreen()
                                        // A tap asked again stays a tap; a recording has no other way back.
                                        if entry.spoken == nil {
                                            thread.askAgain(entry.id, screen: screen)
                                        } else {
                                            _ = thread.ask(entry.words, screen: screen)
                                        }
                                    } : nil,
                                onShown: canRetry ? { life.reportUiFailure("ask_life", action: "shown") } : nil
                            )
                        }
                    }
                    if isLatestAsk, entry.isInterrupted {
                        Button {
                            thread.continueAsk(entry.id, screen: cards.threadScreen())
                        } label: {
                            TintPill(title: "Continue")
                        }
                        .buttonStyle(.plain).frame(minHeight: Metrics.tapTarget)
                    } else if let action = entry.failureAction, let label = failureActionLabel(action) {
                        Button {
                            runFailureAction(action)
                        } label: {
                            TintPill(title: label)
                        }
                        .buttonStyle(.plain).frame(minHeight: Metrics.tapTarget)
                        .disabled(action != .openAgentsSettings && reachability.isOutOfReach)
                        SettingsFailure(text: stepFailure)
                    }
                    if isLatestAsk, !isCalmDismissal, !isVoiceConfirmed, voiceCandidate == nil,
                        entry.spoken?.turn == nil, !entry.isInterrupted,
                        ![.questionClosed, .wakeAlreadyAsked, .wakeDismissed].contains(entry.code)
                    {
                        ThreadProviderDiagnosisRow(
                            entry: entry,
                            settings: settings?.value,
                            integrations: life.integrations.value,
                            isOutOfReach: reachability.isOutOfReach
                        )
                    }
                } else if entry.phase == .stopped {
                    Text(GlanceCopy.stopped).font(.threadCaption).foregroundStyle(Palette.muted)
                } else if thread.activityID == entry.id, !suppressesWorkingLine {
                    WorkingLine(
                        entry: entry, thread: thread,
                        line: StepsLine(
                            verb: entry.progress?.verb ?? (entry.pressId == nil ? nil : PressCopy.processing),
                            what: entry.progress?.what ?? "", stage: .thinking,
                            isCompacting: thread.isCompacting)
                    )
                    .appears(Motion.fade)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                if hasRunningHanded {
                    TimelineView(.everyMinute) { _ in handedRows }
                } else if !handedItems.isEmpty {
                    handedRows
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: live != nil || thread.activityID == entry.id, initial: true) { _, active in
            if active { wasLive = true }
        }
        .onChange(of: live?.hasStreamedContent == true, initial: true) { _, hasStreamed in
            if hasStreamed { wasStreamed = true }
        }
        .onChange(of: live == nil && entry.answer != nil && isLatestAsk, initial: true) { _, answered in
            if answered { life.clearUiFailure("ask_life") }
        }
    }
    private func react(_ reaction: String) { Task { await thread.react(entry.id, with: reaction) } }

    /// The sign-in this phone can do for a failed answer: only while the computer says no account is in.
    private var signIn: MacStep? {
        settings?.value?.macStep("agents").flatMap { $0.signsInHere ? $0 : nil }
    }

    private func failureActionLabel(_ action: MainSessionFailureAction) -> String? {
        if action == .signInOnComputer, signIn != nil { return "Sign in" }
        return switch action {
        case .openAgentsSettings: "Settings › AI usage"
        case .openAIAccounts: "AI accounts on your computer"
        case .signInOnComputer: "Sign in on your computer"
        case .unknown: nil
        }
    }

    private func runFailureAction(_ action: MainSessionFailureAction) {
        if action == .openAIAccounts || action == .signInOnComputer, let signIn, let door {
            door.open(.setupStep(signIn.signInOpening), zoom: .system)
            return
        }
        switch action {
        case .openAgentsSettings:
            door?.openSettings(.area(.aiUsage), zoom: .system)
        case .openAIAccounts, .signInOnComputer:
            stepFailure = nil
            Task {
                stepFailure = await settingsActions.openMacSetupStep("agents").map {
                    "It didn’t open on your computer. \($0)"
                }
            }
        case .unknown:
            break
        }
    }

}

/// Quiet muted line under an answer the live voice gave without asking Life.
