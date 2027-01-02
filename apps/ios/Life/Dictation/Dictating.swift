import AVFAudio
import Accessibility
import AudioPipeline
import FieldDictation
import LifeThreadState
import LifeTransport
import LifeUI
import ServerAPI
import SwiftUI
import UIKit

/// Where a failed dictation is reported, handed to a field so it never observes the whole store.
struct DictationReporter: Equatable {
    let life: LifeStore

    static func == (one: Self, other: Self) -> Bool { one.life === other.life }
}

extension EnvironmentValues {
    @Entry var reportDictation: DictationReporter?
}

struct Dictating: ViewModifier {
    let run: FieldDictationRun
    @Binding var text: String
    let listens: Bool
    let focused: FocusState<Bool>.Binding?
    let resetKey: String
    /// Stable destination key for crash-safe recovery; `nil` for ordinary `.field` inputs that have no recovery UI.
    var recoveryTarget: String?
    let target: Dictation.Target
    let send: ((String) -> Void)?
    /// True when `run` is shared across pushed pages (e.g. Life thread and Matter), so one page appearing or
    /// disappearing never suspends an in-flight dictation owned by the stack.
    var isSharedRun = false
    /// What Send stands for in this field now: changed by the time the words are here, they wait in the field.
    var sendStake: (@MainActor () -> String?)?

    @Environment(\.isTopLayer) private var isTopLayer
    @Environment(\.scenePhase) private var scenePhase
    @Environment(LifeReachability.self) private var reachability: LifeReachability?
    @Environment(ThreadRequests.self) private var cards: ThreadRequests?
    @Environment(LifeThread.self) private var thread: LifeThread?
    @Environment(SyncStore.self) private var sync
    @Environment(\.reportDictation) private var report
    /// What this field said as a sheet covered it, such as the setup its own line opened.
    @State private var covered: (problem: Dictation.Problem, key: String)?

    /// Only the active top-layer composer owns a shared `FieldDictationRun`, so a root composer hidden under a
    /// pushed Request/Matter/Profile page never duplicates configure/suspend/land side effects.
    private var ownsRun: Bool { !isSharedRun || isTopLayer }

    /// Whose computer hears a doubtful recording: another one starts afresh, so none is ever sent across a pairing.
    private var routingKey: String {
        "\(reachability?.pairedOrigin?.absoluteString ?? "")\u{1F}\(reachability?.pairedClientID ?? "")\u{1F}\(sync.pairedServerID ?? "")"
    }

    /// This field as it stands: another computer, page or destination is another one.
    private var fieldKey: String { [routingKey, resetKey, recoveryTargetKey ?? ""].joined(separator: "\u{1F}") }

    /// Scopes dictation recovery to the exact destination (Ask Life, overlay, draft edit, chat, or ordinary text field).
    private var recoveryTargetKey: String? { recoveryTarget }

    func body(content: Content) -> some View {
        let dictation = run.dictation
        content
            .motion(target == .composer ? nil : Motion.standard, value: dictation.phase)
            .motion(target == .composer ? nil : Motion.standard, value: dictation.problem)
            // The start's tap is the microphone's, as the finger goes down (`DictationMic`).
            .haptic(trigger: dictation.phase) { old, new in
                switch (old, new) {
                case (.starting, .writing), (.listening, .writing), (.listening, .rest): .impact(weight: .light)
                default: nil
                }
            }
            .haptic(.error, trigger: dictation.problem) { _, new in new != nil && new != .unsure }
            .onAppear {
                guard ownsRun else { return }
                takeRun()
                if listens { run.start(text: text, isFocused: focused?.wrappedValue ?? false) }
            }
            .onChange(of: ownsRun) { _, active in
                if active { takeRun() } else { covered = dictation.problem.map { ($0, fieldKey) } }
            }
            .onChange(of: ObjectIdentifier(run)) { if ownsRun { takeRun() } }
            .onDisappear {
                if !isSharedRun { run.suspend(clearProblem: false) }
            }
            .onChange(of: resetKey) {
                guard ownsRun else { return }
                if dictation.phase == .writing, dictation.recordingTarget?.contains(":answer:") == true {
                    dictation.disarmSend()
                    return
                }
                run.suspend(clearProblem: true)
                configure(suspending: false)
                restorePendingRecovery()
            }
            .onChange(of: recoveryTarget) {
                guard ownsRun else { return }
                if run.dictation.phase == .rest {
                    run.suspend(clearProblem: true)
                }
                run.dictation.recoveryStore = recoveryTargetKey != nil ? .shared : nil
                run.dictation.recoveryTarget = recoveryTargetKey
                if run.dictation.phase == .rest {
                    restorePendingRecovery()
                }
            }
            .onChange(of: routingKey) {
                guard ownsRun else { return }
                run.suspend(clearProblem: true)
                configure(suspending: false)
                restorePendingRecovery()
            }
            .onChange(of: scenePhase) { _, phase in
                guard ownsRun, phase == .active else { return }
                run.dictation.pruneExpiredProblem()
                run.dictation.recheckPermission()
            }
            .onChange(of: dictation.phase) { _, now in if ownsRun, now == .rest { run.keepUnsure(text) } }
            .onChange(of: text) { _, now in if ownsRun { run.textChanged(to: now) } }
            .onChange(of: dictation.landed) { _, landed in
                if ownsRun, let landed { take(landed) }
            }
    }

    /// The field comes to its run: the words that landed meanwhile first, then a dictation still going on as it is.
    private func takeRun() {
        let dictation = run.dictation
        if isSharedRun, let landed = dictation.landed { take(landed) }
        let isContinuing = isSharedRun && dictation.isUnfinished
        // Nothing about it changed: what Life heard ahead of its end still serves.
        if isContinuing, dictation.recoveryTarget == recoveryTargetKey { return }
        // Back from a sheet, its failed recording still waits for him: only this copy may exist (`recoveryTarget` nil).
        if isSharedRun, let covered, covered.key == fieldKey, covered.problem.hasSavedAudio,
            dictation.problem == covered.problem
        {
            return
        }
        configure(suspending: !isContinuing)
        if !isContinuing { restorePendingRecovery() }
    }

    private func take(_ landed: Dictation.Landed) {
        let dictation = run.dictation
        if let original = dictation.recordingTarget, original != recoveryTargetKey,
            original.hasPrefix("composer:draft:"), original.contains(":answer:")
        {
            guard let cards, dictation.claimLanded(landed) else { return }
            cards.holdTranscript(landed.words, for: String(original.dropFirst("composer:draft:".count)))
            dictation.confirmLanded(landed.recoveryID)
            return
        }
        let asked = thread?.asksSent
        if run.land(landed, in: $text, target: target, destination: recoveryTargetKey, send: send) {
            // Words sent to Life as they land are felt as the ask they became (`RootView`).
            if thread?.asksSent == asked { Haptics.play(.success) }
        }
    }

    private func restorePendingRecovery() {
        defer { run.keepUnsure(text) }
        guard
            let pending: DictationRecoveryStore.PendingRecording = run.dictation.recoveryTargets.lazy
                .compactMap({ DictationRecoveryStore.shared.latestPending(forTarget: $0) }).first
        else { return }
        do {
            let pcm: Data = try DictationRecoveryStore.shared.loadPCM(id: pending.id)
            if !pcm.isEmpty {
                run.dictation.restorePendingRecovery(id: pending.id, pcm: pcm, createdAt: pending.createdAt)
            }
        } catch { /* ignore unreadable recovery file */  }
    }

    private func configure(suspending: Bool = true) {
        if let sendStake { run.dictation.liveDestination = sendStake }
        run.dictation.recoveryTarget = recoveryTargetKey
        run.dictation.earlierRecoveryTarget = { [weak cards = self.cards] target in
            let prefix = "composer:draft:"
            guard target.hasPrefix(prefix) else { return nil }
            return cards?.earlierAnswerKey(String(target.dropFirst(prefix.count))).map { prefix + $0 }
        }
        #if DEBUG && targetEnvironment(simulator)
            if let replay = E2EComposer.replay {
                run.dictation.configure(
                    for: target, begin: replay.begin, words: replay.words, listenAhead: replay.ahead,
                    suspending: suspending)
                return
            }
        #endif
        run.dictation.recoveryStore = recoveryTargetKey != nil ? .shared : nil
        let client: ServerClient? = sync.client
        let phone = AppleThenHost.Phone(locales: Self.spokenLocales)
        // The speech models he may need come before he does, never on his mobile data.
        if target == .composer, [.wifi, .wired].contains(sync.path.network) { Task { _ = await phone.prepare() } }
        let heard = AppleThenHost(
            host: client.map { client in
                .init(client: client) { try DictationRecording.encodeOggOpus(pcm16kMono: $0) }
            }, phone: phone)
        let capture: Dictation.Begin = DictationCapture.run(
            sync: sync,
            recovery: recoveryTargetKey != nil
                ? .init(store: .shared, target: { [weak run] in run?.dictation.recoveryTarget })
                : nil,
            preflight: AppleThenHost.preflight(isPaired: client != nil) {
                try await AppleSpeechDictation.live.checkAvailability(locales: Self.spokenLocales())
            })
        run.dictation.configure(
            for: target,
            begin: { ended in
                async let resetHeard: Void = heard.begin()
                let active = try await capture(ended)
                await resetHeard
                return active
            },
            words: { pcm in
                let start = ContinuousClock.now
                let written = try await heard.words(pcm)
                // Never his words: how long he waited, for how much speech, and who wrote it.
                appEvent(
                    "dictation.written",
                    [
                        "by": written.isFromHost ? "computer" : "phone",
                        "ms": "\(Int(start.duration(to: .now) / .milliseconds(1)))",
                        "seconds": "\(pcm.count / 32_000)", "unsure": "\(written.isUnsure)",
                    ])
                return written
            },
            listenAhead: { await heard.listenAhead($0) },
            suspending: suspending)
        run.dictation.settled = { [report] outcome in
            Task {
                let trace = await heard.trace
                appEvent(
                    "dictation.\(outcome.rawValue)",
                    [
                        "computer": trace.computer.rawValue, "languages": trace.languages.joined(separator: ","),
                        "missing": trace.missing.joined(separator: ","), "phone": trace.phone.rawValue,
                    ])
                report?.life.reportDictationFailure(
                    .dictationFailure(
                        phone: trace.phone.rawValue, computer: trace.computer.rawValue, languages: trace.languages,
                        missing: trace.missing, appleError: trace.appleError, outcome: outcome.rawValue))
            }
        }
    }

    /// Read at each hearing: he can add a keyboard while the app is open.
    @MainActor private static func spokenLocales() -> [Locale] {
        AppleSpeechDictation.spokenLocales(
            keyboards: UITextInputMode.activeInputModes.compactMap(\.primaryLanguage).filter { $0 != "emoji" })
    }
}
