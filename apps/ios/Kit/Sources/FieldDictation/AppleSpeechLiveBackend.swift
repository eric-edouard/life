import AVFAudio
import CoreMedia
import Foundation
import os
#if !os(watchOS)
    import Speech
#endif

#if !os(watchOS)
    /// Live `AppleSpeechDictation.Backend` powered by Apple's on-device `SpeechAnalyzer` (`SpeechTranscriber` and
    /// `DictationTranscriber`) and `AssetInventory`. Never calls `SFSpeechRecognizer` and never sends audio off-device.
    internal struct AppleSpeechLiveBackend: AppleSpeechDictation.Backend {
        internal enum Module {
            case dictation(DictationTranscriber)
            case speech(SpeechTranscriber)

            internal var raw: any SpeechModule {
                switch self {
                case .dictation(let transcriber): transcriber
                case .speech(let transcriber): transcriber
                }
            }

            internal func collectFinal() async throws -> AppleSpeechDictation.Heard {
                var parts: [String] = []
                var words: [AppleSpeechDictation.Word] = []
                func keep(_ text: AttributedString) {
                    parts.append(String(text.characters))
                    for run in text.runs {
                        guard let confidence = run.transcriptionConfidence, let range = run.audioTimeRange else {
                            continue
                        }
                        words.append(
                            .init(start: range.start.seconds, end: range.end.seconds, confidence: confidence))
                    }
                }
                switch self {
                case .dictation(let transcriber):
                    for try await result in transcriber.results where result.isFinal { keep(result.text) }
                case .speech(let transcriber):
                    for try await result in transcriber.results where result.isFinal { keep(result.text) }
                }
                return AppleSpeechDictation.Heard(text: AppleSpeechDictation.joinFinalParts(parts), words: words)
            }
        }

        private static let pcmSampleRate: Double = 16_000
        private static let chunkFrames: Int = 16_000
        private static let log: Logger = .init(subsystem: "app.life", category: "dictation")

        internal var isSpeechTranscriberAvailable: Bool { SpeechTranscriber.isAvailable }

        private static func enqueuePCM(
            _ pcm16kMono: Data, as analyzerFormat: AVAudioFormat,
            into continuation: AsyncStream<AnalyzerInput>.Continuation
        ) throws {
            guard
                let sourceFormat: AVAudioFormat = .init(
                    commonFormat: .pcmFormatInt16, sampleRate: Self.pcmSampleRate, channels: 1, interleaved: false),
                let converter: AVAudioConverter = .init(from: sourceFormat, to: analyzerFormat)
            else {
                throw AppleDictationError.transcriptionFailed
            }
            let totalFrames: Int = pcm16kMono.count / MemoryLayout<Int16>.size
            var offset: Int = 0
            while offset < totalFrames {
                try Task.checkCancellation()
                let count: Int = min(Self.chunkFrames, totalFrames - offset)
                guard
                    let buffer: AVAudioPCMBuffer = .init(
                        pcmFormat: sourceFormat, frameCapacity: AVAudioFrameCount(count)),
                    let channel: UnsafeMutablePointer<Int16> = buffer.int16ChannelData?[0]
                else {
                    throw AppleDictationError.transcriptionFailed
                }
                buffer.frameLength = AVAudioFrameCount(count)
                pcm16kMono.withUnsafeBytes { raw in
                    guard let base: UnsafePointer<Int16> = raw.bindMemory(to: Int16.self).baseAddress else { return }
                    channel.update(from: base + offset, count: count)
                }
                offset += count
                let converted = try Self.convert(buffer, with: converter, isLast: offset >= totalFrames)
                if converted.frameLength > 0 { continuation.yield(AnalyzerInput(buffer: converted)) }
            }
        }

        /// One chunk into the analyzer's format; the last also drains what the converter's filter still holds.
        private static func convert(
            _ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter, isLast: Bool
        ) throws -> AVAudioPCMBuffer {
            let ratio = converter.outputFormat.sampleRate / converter.inputFormat.sampleRate
            guard
                let out: AVAudioPCMBuffer = .init(
                    pcmFormat: converter.outputFormat,
                    frameCapacity: AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64)
            else { throw AppleDictationError.transcriptionFailed }
            var given = false
            var error: NSError?
            let status = converter.convert(to: out, error: &error) { _, inputStatus in
                if given {
                    inputStatus.pointee = isLast ? .endOfStream : .noDataNow
                    return nil
                }
                given = true
                inputStatus.pointee = .haveData
                return buffer
            }
            guard error == nil, status != .error else { throw AppleDictationError.transcriptionFailed }
            return out
        }

        private static func mapError(
            _ error: any Error, defaultTo fallback: AppleDictationError
        ) -> AppleDictationError {
            if let dictationError: AppleDictationError = error as? AppleDictationError { return dictationError }
            if let speechError: SFSpeechError = error as? SFSpeechError {
                switch speechError.code {
                case .cannotAllocateUnsupportedLocale:
                    return .unsupportedLanguage
                case .noModel, .assetLocaleNotAllocated, .tooManyAssetLocalesAllocated, .insufficientResources:
                    return .modelUnavailable
                default:
                    return fallback
                }
            }
            return fallback
        }

        internal func speechTranscriberLocale(equivalentTo locale: Locale) async -> Locale? {
            await SpeechTranscriber.supportedLocale(equivalentTo: locale)
        }

        internal func dictationTranscriberLocale(equivalentTo locale: Locale) async -> Locale? {
            await DictationTranscriber.supportedLocale(equivalentTo: locale)
        }

        internal func hasAnyDictationLocale() async -> Bool {
            !(await DictationTranscriber.supportedLocales).isEmpty
        }

        private static func module(_ recognizer: AppleSpeechDictation.Recognizer) -> Module {
            switch recognizer {
            case .speech(let locale):
                let preset: SpeechTranscriber.Preset = .transcription
                return .speech(
                    SpeechTranscriber(
                        locale: locale, transcriptionOptions: preset.transcriptionOptions,
                        reportingOptions: preset.reportingOptions,
                        attributeOptions: preset.attributeOptions.union([.transcriptionConfidence, .audioTimeRange])))
            case .dictation(let locale):
                let preset: DictationTranscriber.Preset = .longDictation
                return .dictation(
                    DictationTranscriber(
                        locale: locale, contentHints: preset.contentHints,
                        transcriptionOptions: preset.transcriptionOptions, reportingOptions: preset.reportingOptions,
                        attributeOptions: preset.attributeOptions.union([.transcriptionConfidence, .audioTimeRange])))
            }
        }

        internal func ready(
            _ recognizers: [AppleSpeechDictation.Recognizer]
        ) async throws -> [AppleSpeechDictation.Recognizer] {
            try await releaseOthers(than: recognizers)
            var installed: [AppleSpeechDictation.Recognizer] = []
            var missing: [AppleSpeechDictation.Recognizer] = []
            for recognizer in recognizers {
                switch await AssetInventory.status(forModules: [Self.module(recognizer).raw]) {
                case .installed: installed.append(recognizer)
                case .supported, .downloading: missing.append(recognizer)
                case .unsupported: break
                @unknown default: break
                }
            }
            if installed.isEmpty, missing.isEmpty {
                throw SpeechTranscriber.isAvailable ? AppleDictationError.unsupportedLanguage : .unsupportedDevice
            }
            // One already on its way is left alone: this runs for every stretch heard while he speaks. In a task of its
            // own: a dictation that ends never stops the download.
            for recognizer in missing where await !isDownloading(recognizer) && Self.mayAsk(for: recognizer) {
                Task {
                    do {
                        try await install(recognizer)
                        Self.errors.withLock { $0.model = nil }
                    } catch {
                        Self.errors.withLock { $0.model = Self.code(of: error) }
                        Self.log.notice("speech model not here yet: \(String(describing: error), privacy: .public)")
                    }
                }
            }
            return installed
        }

        /// When each model was last asked for. Out of reach the request fails at once, and a wait looks every second.
        private static let askedAt: OSAllocatedUnfairLock<[AppleSpeechDictation.Recognizer: ContinuousClock.Instant]> =
            .init(initialState: [:])

        /// The last hearing's error, and the last model's that did not come.
        private static let errors: OSAllocatedUnfairLock<(hearing: String?, model: String?)> = .init(
            initialState: (nil, nil))

        internal var lastError: String? { Self.errors.withLock { $0.hearing ?? $0.model } }

        /// An error's family and number alone, never its text: a closed code that may leave in a report.
        internal static func code(of error: any Error) -> String {
            let error = error as NSError
            let family: String =
                switch error.domain {
                case SFSpeechError.errorDomain: "speech"
                case NSURLErrorDomain: "url"
                case NSCocoaErrorDomain: "cocoa"
                case NSPOSIXErrorDomain: "posix"
                default: "other"
                }
            return "\(family):\(error.code)"
        }

        private static func mayAsk(for recognizer: AppleSpeechDictation.Recognizer) -> Bool {
            askedAt.withLock { asked in
                if let last = asked[recognizer], last.duration(to: .now) < .seconds(15) { return false }
                asked[recognizer] = .now
                return true
            }
        }

        private func isDownloading(_ recognizer: AppleSpeechDictation.Recognizer) async -> Bool {
            await AssetInventory.status(forModules: [Self.module(recognizer).raw]) == .downloading
        }

        /// The system holds at most `maximumReservedLocales` languages for an app, across its launches: one he took out
        /// of his list gives its place back.
        private func releaseOthers(than recognizers: [AppleSpeechDictation.Recognizer]) async throws {
            let kept: [String] = recognizers.map { recognizer in
                switch recognizer {
                case .dictation(let locale), .speech(let locale): locale.identifier(.bcp47)
                }
            }
            for reserved in await AssetInventory.reservedLocales
            where !kept.contains(reserved.identifier(.bcp47)) {
                _ = await AssetInventory.release(reservedLocale: reserved)
            }
            try Task.checkCancellation()
        }

        /// Downloads Apple's model file for one language; no user audio leaves the device.
        private func install(_ recognizer: AppleSpeechDictation.Recognizer) async throws {
            guard
                let request: AssetInstallationRequest = try await AssetInventory.assetInstallationRequest(
                    supporting: [Self.module(recognizer).raw])
            else { return }
            try await request.downloadAndInstall()
        }

        internal func hear(
            pcm16kMono: Data, with recognizers: [AppleSpeechDictation.Recognizer]
        ) async throws -> [AppleSpeechDictation.Heard] {
            try Task.checkCancellation()
            Self.errors.withLock { $0.hearing = nil }
            let modules: [Module] = recognizers.map(Self.module)
            guard
                let analyzerFormat: AVAudioFormat = await SpeechAnalyzer.bestAvailableAudioFormat(
                    compatibleWith: modules.map(\.raw))
            else {
                // No sound these recognizers take in common, or at all.
                Self.errors.withLock { $0.hearing = "life:1" }
                throw AppleDictationError.transcriptionFailed
            }
            let (inputSequence, inputContinuation):
                (
                    AsyncStream<AnalyzerInput>, AsyncStream<AnalyzerInput>.Continuation
                ) = AsyncStream.makeStream(of: AnalyzerInput.self)
            defer { inputContinuation.finish() }
            do {
                try Self.enqueuePCM(pcm16kMono, as: analyzerFormat, into: inputContinuation)
                inputContinuation.finish()
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                throw AppleDictationError.transcriptionFailed
            }

            let analyzer: SpeechAnalyzer = .init(modules: modules.map(\.raw))
            let collects: [Task<AppleSpeechDictation.Heard, any Error>] = modules.map { module in
                Task { try await module.collectFinal() }
            }
            do {
                return try await withTaskCancellationHandler {
                    let lastTime: CMTime? = try await analyzer.analyzeSequence(inputSequence)
                    try Task.checkCancellation()
                    if let lastTime {
                        try await analyzer.finalizeAndFinish(through: lastTime)
                    } else {
                        await analyzer.cancelAndFinishNow()
                    }
                    var heard: [AppleSpeechDictation.Heard] = []
                    for collect in collects { heard.append(try await collect.value) }
                    return heard
                } onCancel: {
                    for collect in collects { collect.cancel() }
                    Task { await analyzer.cancelAndFinishNow() }
                }
            } catch {
                for collect in collects { collect.cancel() }
                await analyzer.cancelAndFinishNow()
                if Task.isCancelled || error is CancellationError { throw CancellationError() }
                Self.errors.withLock { $0.hearing = Self.code(of: error) }
                throw Self.mapError(error, defaultTo: .transcriptionFailed)
            }
        }
    }
#endif
