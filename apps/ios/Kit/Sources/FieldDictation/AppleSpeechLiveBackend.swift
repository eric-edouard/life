import AVFAudio
import CoreMedia
import Foundation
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
                var confidences: [Double] = []
                func keep(_ text: AttributedString) {
                    parts.append(String(text.characters))
                    for run in text.runs { if let value = run.transcriptionConfidence { confidences.append(value) } }
                }
                switch self {
                case .dictation(let transcriber):
                    for try await result in transcriber.results where result.isFinal { keep(result.text) }
                case .speech(let transcriber):
                    for try await result in transcriber.results where result.isFinal { keep(result.text) }
                }
                return AppleSpeechDictation.Heard(
                    text: AppleSpeechDictation.joinFinalParts(parts),
                    confidence: confidences.isEmpty ? nil : confidences.reduce(0, +) / Double(confidences.count))
            }
        }

        private static let pcmSampleRate: Double = 16_000
        private static let chunkFrames: Int = 16_000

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

        internal func transcribeWithSpeechTranscriber(
            pcm16kMono: Data, locale: Locale
        ) async throws -> AppleSpeechDictation.Heard {
            let preset: SpeechTranscriber.Preset = .transcription
            let transcriber: SpeechTranscriber = .init(
                locale: locale, transcriptionOptions: preset.transcriptionOptions,
                reportingOptions: preset.reportingOptions,
                attributeOptions: preset.attributeOptions.union([.transcriptionConfidence]))
            try await ensureAssetsInstalled(for: [transcriber], locale: locale)
            return try await runAnalyzer(module: .speech(transcriber), pcm16kMono: pcm16kMono)
        }

        internal func transcribeWithDictationTranscriber(
            pcm16kMono: Data, locale: Locale
        ) async throws -> AppleSpeechDictation.Heard {
            let preset: DictationTranscriber.Preset = .longDictation
            let transcriber: DictationTranscriber = .init(
                locale: locale, contentHints: preset.contentHints, transcriptionOptions: preset.transcriptionOptions,
                reportingOptions: preset.reportingOptions,
                attributeOptions: preset.attributeOptions.union([.transcriptionConfidence]))
            try await ensureAssetsInstalled(for: [transcriber], locale: locale)
            return try await runAnalyzer(module: .dictation(transcriber), pcm16kMono: pcm16kMono)
        }

        /// Ensures the system's on-device speech model asset for `modules` is installed via `AssetInventory`.
        /// Downloading an asset fetches Apple's model file only; no user audio leaves the device.
        private func ensureAssetsInstalled(for modules: [any SpeechModule], locale: Locale) async throws {
            let status: AssetInventory.Status = await AssetInventory.status(forModules: modules)
            switch status {
            case .installed:
                return
            case .unsupported:
                throw SpeechTranscriber.isAvailable
                    ? AppleDictationError.unsupportedLanguage : .unsupportedDevice
            case .supported, .downloading:
                try await installAssets(for: modules, locale: locale)
            @unknown default:
                throw AppleDictationError.modelUnavailable
            }
        }

        private func installAssets(for modules: [any SpeechModule], locale: Locale) async throws {
            try Task.checkCancellation()
            let targetID: String = locale.identifier(.bcp47)
            let reserved: [Locale] = await AssetInventory.reservedLocales
            if !reserved.contains(where: { $0.identifier(.bcp47) == targetID }),
                reserved.count >= AssetInventory.maximumReservedLocales,
                let oldest: Locale = reserved.first
            {
                _ = await AssetInventory.release(reservedLocale: oldest)
            }
            do {
                guard
                    let request: AssetInstallationRequest = try await AssetInventory.assetInstallationRequest(
                        supporting: modules)
                else {
                    return
                }
                try await withTaskCancellationHandler {
                    try await request.downloadAndInstall()
                } onCancel: {
                    request.progress.cancel()
                }
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                if Task.isCancelled { throw CancellationError() }
                throw Self.mapError(error, defaultTo: .modelUnavailable)
            }
        }

        private func runAnalyzer(module: Module, pcm16kMono: Data) async throws -> AppleSpeechDictation.Heard {
            try Task.checkCancellation()
            guard
                let analyzerFormat: AVAudioFormat = await SpeechAnalyzer.bestAvailableAudioFormat(
                    compatibleWith: [module.raw])
            else {
                throw AppleDictationError.transcriptionFailed
            }
            let (inputSequence, inputContinuation):
                (
                    AsyncStream<AnalyzerInput>, AsyncStream<AnalyzerInput>.Continuation
                ) = AsyncStream.makeStream(of: AnalyzerInput.self)
            do {
                try Self.enqueuePCM(pcm16kMono, as: analyzerFormat, into: inputContinuation)
                inputContinuation.finish()
            } catch is CancellationError {
                inputContinuation.finish()
                throw CancellationError()
            } catch {
                inputContinuation.finish()
                throw AppleDictationError.transcriptionFailed
            }

            let analyzer: SpeechAnalyzer = .init(modules: [module.raw])
            let collect: Task<AppleSpeechDictation.Heard, any Error> = Task { try await module.collectFinal() }
            do {
                return try await withTaskCancellationHandler {
                    let lastTime: CMTime? = try await analyzer.analyzeSequence(inputSequence)
                    try Task.checkCancellation()
                    if let lastTime {
                        try await analyzer.finalizeAndFinish(through: lastTime)
                    } else {
                        await analyzer.cancelAndFinishNow()
                    }
                    return try await collect.value
                } onCancel: {
                    collect.cancel()
                    Task { await analyzer.cancelAndFinishNow() }
                }
            } catch is CancellationError {
                collect.cancel()
                await analyzer.cancelAndFinishNow()
                throw CancellationError()
            } catch {
                collect.cancel()
                await analyzer.cancelAndFinishNow()
                if Task.isCancelled { throw CancellationError() }
                throw Self.mapError(error, defaultTo: .transcriptionFailed)
            }
        }
    }
#endif
