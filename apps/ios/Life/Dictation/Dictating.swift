import AVFAudio
import Accessibility
import AudioPipeline
import FieldDictation
import Library
import LifeUI
import ServerAPI
import SwiftUI

struct Dictating: ViewModifier {
    let run: FieldDictationRun
    @Binding var text: String
    let listens: Bool
    let focused: FocusState<Bool>.Binding?
    let resetKey: String
    /// Stable destination key for crash-safe recovery; `nil` for ordinary `.field` inputs that have no recovery UI.
    var recoveryTarget: String?
    internal let target: ServerClient.DictationTarget
    let send: ((String) -> Void)?

    @AppStorage(PhoneDictationMode.key) private var storedMode: String = ""
    @Environment(\.library) private var library
    @Environment(LifeStore.self) private var life: LifeStore?
    @Environment(SyncStore.self) private var sync

    private var pairing: PhoneDictationMode.Pairing? {
        PhoneDictationMode.Pairing(
            lifeOrigin: life?.pairedOrigin?.absoluteString,
            lifeClientID: life?.pairedClientID,
            voiceServerID: sync.pairedServerID)
    }

    private var mode: PhoneDictationMode {
        PhoneDictationMode.resolve(stored: storedMode, pairing: pairing)
    }

    private var routingKey: String {
        "\(mode.rawValue)\u{1F}\(pairing?.lifeID ?? "")\u{1F}\(pairing?.voiceServerID ?? "")"
    }

    private var effectiveTarget: ServerClient.DictationTarget {
        if target == .composer, mode == .remote { return .composerRemote }
        return target
    }

    /// Scopes composer recovery to the exact destination (Ask Life, overlay, draft edit, or a specific chat).
    /// Ordinary `.field` inputs are not journaled because they have no recovery UI.
    private var recoveryTargetKey: String? {
        guard target != .field else { return nil }
        return recoveryTarget
    }

    func body(content: Content) -> some View {
        let dictation = run.dictation
        content
            .motion(target == .composer ? nil : Motion.standard, value: dictation.phase)
            .motion(Motion.standard, value: dictation.problem)
            .sensoryFeedback(trigger: dictation.phase) { old, new in
                switch (old, new) {
                case (.rest, .starting): .impact(weight: .medium)
                case (.starting, .writing), (.listening, .writing): .impact(weight: .light)
                default: nil
                }
            }
            .sensoryFeedback(.success, trigger: dictation.landed)
            .sensoryFeedback(.error, trigger: dictation.problem) { _, new in new != nil }
            .onAppear {
                configure()
                restorePendingIfComposer()
                if listens { run.start(text: text, focused: focused) }
            }
            .onDisappear { run.suspend(clearProblem: false) }
            .onChange(of: resetKey) {
                run.suspend(clearProblem: true)
                configure()
                restorePendingIfComposer()
            }
            .onChange(of: recoveryTarget) {
                run.suspend(clearProblem: true)
                configure()
                restorePendingIfComposer()
            }
            .onChange(of: routingKey) {
                run.suspend(clearProblem: true)
                configure()
                restorePendingIfComposer()
            }
            .onChange(of: dictation.landed) { _, landed in
                if let landed {
                    run.land(landed, in: $text, target: effectiveTarget, send: send)
                }
            }
    }

    private func restorePendingIfComposer() {
        guard let targetKey: String = recoveryTargetKey else { return }
        guard
            let pending: DictationRecoveryStore.PendingRecording = DictationRecoveryStore.shared.latestPending(
                forTarget: targetKey, matchingMode: mode, pairingScope: pairing?.scope)
        else { return }
        do {
            let pcm: Data = try DictationRecoveryStore.shared.loadPCM(id: pending.id)
            if !pcm.isEmpty {
                run.dictation.restorePendingRecovery(id: pending.id, pcm: pcm)
            }
        } catch { /* ignore unreadable recovery file */  }
    }

    private func recoveryContext(for destinationMode: PhoneDictationMode) -> DictationCapture.RecoveryContext? {
        recoveryTargetKey.map { targetKey in
            DictationCapture.RecoveryContext(
                store: DictationRecoveryStore.shared, mode: destinationMode, target: targetKey,
                pairingScope: pairing?.scope)
        }
    }

    private func configure() {
        #if DEBUG && targetEnvironment(simulator)
            if target == .composer, let replay: DictationDestination = E2EComposer.replay {
                run.dictation.route(
                    to: E2EComposer.mode, apple: replay, host: replay, remote: replay, target: target)
                return
            }
        #endif
        let currentMode: PhoneDictationMode = mode
        run.dictation.recoveryStore = recoveryTargetKey != nil ? DictationRecoveryStore.shared : nil
        run.dictation.prepareRecoveredAudio = { pcm in
            currentMode == .appleOnDevice ? pcm : try DictationRecording.encodeOggOpus(pcm16kMono: pcm)
        }
        // Apple first; his paired computer once when Apple can't hear it (`AppleThenHost`, his ruling of 21 Dec 2026).
        let fallbackClient: ServerClient? = sync.client
        let appleBegin: Dictation.Begin = DictationCapture.run(
            library: library, sync: sync, encoding: .pcm16kMono,
            recovery: recoveryContext(for: .appleOnDevice)
        ) {
            do {
                try await AppleSpeechDictation.live.checkAvailability()
            } catch let failure as AppleDictationError {
                // A phone language or device Apple can't hear still records when his computer can.
                if fallbackClient == nil { throw failure }
            }
        }
        let hostFallback: (@Sendable (Data) async throws -> String)? = fallbackClient.map { client in
            { pcm in
                let ogg: Data = try DictationRecording.encodeOggOpus(pcm16kMono: pcm)
                return try await client.dictationWords(ogg, target: .field)
            }
        }
        let appleWords: Dictation.Words = { pcm in
            try await AppleThenHost.words(
                pcm16kMono: pcm, apple: { try await AppleSpeechDictation.live.hear(pcm16kMono: $0) },
                host: hostFallback)
        }
        // Pin both the previews and the final to the same pairing, including retries.
        let client: ServerClient = (mode == .pairedHost || mode == .remote) ? (sync.client ?? .unpaired) : .unpaired
        let hostTarget: ServerClient.DictationTarget = target == .field ? .field : .composer
        let remoteTarget: ServerClient.DictationTarget = target == .field ? .field : .composerRemote
        run.dictation.route(
            to: mode,
            apple: DictationDestination(begin: appleBegin, words: appleWords),
            host: serverDestination(client: client, mode: .pairedHost, target: hostTarget),
            remote: serverDestination(client: client, mode: .remote, target: remoteTarget),
            target: effectiveTarget)
    }

    private func serverDestination(
        client: ServerClient, mode destinationMode: PhoneDictationMode,
        target destinationTarget: ServerClient.DictationTarget
    ) -> DictationDestination {
        let begin: Dictation.Begin = DictationCapture.run(
            library: library, sync: sync, encoding: .oggOpus,
            recovery: recoveryContext(for: destinationMode), preflight: nil)
        let finalWords: Dictation.Words = { audio in
            try await client.dictationWords(audio, target: destinationTarget, isPreview: false)
        }
        let previewWords: Dictation.Words? =
            if destinationMode == .pairedHost && destinationTarget == .composer {
                { @Sendable audio in
                    try await client.dictationWords(audio, target: destinationTarget, isPreview: true)
                }
            } else {
                nil
            }
        return DictationDestination(begin: begin, words: finalWords, previewWords: previewWords)
    }
}
