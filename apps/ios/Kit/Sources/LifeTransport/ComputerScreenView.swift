import Foundation
import LifeWire
import MacLink
import Observation

/// One look at his computer, from his tap to its end: what is shown, and his hands' batches, one on its way at a time.
/// It opens again by itself only where his token ran out; every other end waits for his tap.
@preconcurrency @MainActor @Observable public final class ComputerScreenView {
    public enum Phase: Equatable, Sendable {
        case connecting, live
        case ended(ComputerScreen.Ending)
        /// The computer refused this phone's pairing (`MCPError.unknownPhone`): pairing again is the way back in.
        case unknownPhone
        /// His computer is proven too old to show it (`MCPError.needsUpdate`): Updates is the way on.
        case needsUpdate(String)
        /// The way there failed, in words.
        case lost(String)
    }

    /// What a failed call leaves here: only a typed refusal speaks of the pairing or of a version.
    private static func phase(after error: MCPError) -> Phase {
        switch error {
        case .notPaired: .ended(.revoked)
        case .unknownPhone: .unknownPhone
        case .needsUpdate(let why): .needsUpdate(why)
        default: .lost(error.reason)
        }
    }

    public enum ClipboardCopyOutcome: Equatable, Sendable {
        case text(String)
        case empty
        case image
        case tooLarge
        /// Nothing ran: `updateNeeded` says why.
        case needsUpdate
        case failed(String)
    }

    public enum ClipboardPasteOutcome: Equatable, Sendable {
        /// Written to computer clipboard and pasted via ⌘V / Ctrl+V.
        case pasted
        /// Written to computer clipboard only (look-only mode: `!screen.canControl`).
        case copiedOnly
        case empty
        case tooLarge
        /// Nothing ran: `updateNeeded` says why.
        case needsUpdate
        case failed(String)
    }

    public enum CardFillOutcome: Equatable, Sendable {
        /// The parts the page then holds; none when Life found no field for them.
        case filled(Set<ComputerScreen.CardPart.Kind>)
        /// Nothing was typed: `updateNeeded` says why.
        case needsUpdate
        case failed(String)
    }

    public struct Notice: Equatable, Sendable {
        public let id: Int
        public let message: String
    }

    /// What draws the pictures (`ComputerScreenPicture`, the app's); false where it needs a whole one first.
    public var draw: (@MainActor (ComputerScreen.Heard) -> Bool)?
    public private(set) var phase = Phase.connecting
    public private(set) var screen: ComputerScreen.Screen?
    /// Windows takes his taps and words for what is in front only at the computer.
    public private(set) var isOutOfReach = false
    /// Whether there is a page there to type his card into.
    public private(set) var canFillCard = false
    /// Lightweight summary of what is on the computer's clipboard (updated over the stream or on read/write).
    public private(set) var clipboardPreview: ComputerScreen.ClipboardPreview?
    /// Latest non-fatal status/fallback notice from the computer (shown via Toasts).
    public private(set) var notice: Notice?
    /// What his last clipboard or card tap needs his computer updated for; the screen itself goes on.
    public private(set) var updateNeeded: String?
    /// Why his last clipboard or card tap didn't do all he asked, said over the screen; never with `updateNeeded`.
    public private(set) var problem: Notice?

    /// Acknowledgements travel alone at most this often.
    private static let ackEvery = Duration.milliseconds(120)
    private static let retryAfter = Duration.milliseconds(400)
    private static let tries = 3
    private static let startupRetries = 2
    /// The server's own bounds on one batch and one text.
    private static let mostInputs = 64
    static let longestText = 2000
    /// With one text past it, a batch stays well under the 64 KB the server reads.
    private static let mostWords = 4000
    /// A hand this far ahead of the link has lost it.
    private static let mostWaiting = 1000

    @ObservationIgnored private let api: any LifeAPI
    @ObservationIgnored private let wait: @Sendable (Duration) async throws -> Void
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private var retrySoon: Task<Void, Never>?
    @ObservationIgnored private var sending: Task<Void, Never>?
    @ObservationIgnored private var ackSoon: Task<Void, Never>?
    @ObservationIgnored private var clipboardRefresh: Task<Void, Never>?
    @ObservationIgnored private var view: String?
    @ObservationIgnored private var batches = 0
    @ObservationIgnored private var startupAttempt = 0
    @ObservationIgnored private var waiting: [ComputerScreen.Input] = []
    @ObservationIgnored private var asked: (display: UInt32?, phoneScreen: ComputerScreen.PhoneScreen?, refresh: Bool) =
        (nil, nil, false)
    @ObservationIgnored private var pendingPhoneScreen: ComputerScreen.PhoneScreen?
    @ObservationIgnored private var drawn: UInt32?
    @ObservationIgnored private var acked: UInt32?
    @ObservationIgnored private var noticeCount = 0

    @preconcurrency
    public init(
        api: any LifeAPI, wait: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) { (self.api, self.wait) = (api, wait) }

    /// Opens the view, or opens it again after an end.
    public func open() {
        startupAttempt = 0
        openStream()
    }

    private func openStream() {
        stop()
        phase = .connecting
        let (heard, sink) = AsyncStream<ComputerScreen.Heard>.makeStream()
        reading = Task { [weak self, api] in
            let call = Task {
                defer { sink.finish() }
                try await api.viewComputerScreen { sink.yield($0) }
            }
            await withTaskCancellationHandler {
                for await one in heard {
                    guard !Task.isCancelled, let self else { break }
                    self.hear(one)
                }
            } onCancel: {
                call.cancel()
            }
            // Ended here too when this view was let go of without a `close`.
            call.cancel()
            let result = await call.result
            guard !Task.isCancelled, let self, !self.isOver else { return }
            if case .failure(let error) = result {
                let mcpError = MCPError.of(error)
                if mcpError.isTransient || mcpError == .timedOut, self.retryBeforeFirstFrame() {
                    return
                }
                self.end(Self.phase(after: mcpError))
            } else {
                if self.retryBeforeFirstFrame() {
                    return
                }
                self.end(.lost("The connection to your computer dropped."))
            }
        }
    }

    /// His Close, or the app left: the computer is told, so it lets go at once rather than when the link times out.
    public func close() async {
        let ended = view.map { ComputerScreen.Batch(view: $0, batch: batches + 1, end: true) }
        end(.ended(.closed))
        // Lost is fine: the stream's own end, or the computer's 10 s of silence, says the same.
        if let ended { _ = try? await api.sendComputerScreenInput(ended) }
    }

    // MARK: His hands

    public func act(_ inputs: [ComputerScreen.Input]) {
        guard phase == .live, screen?.canControl == true else { return }
        for input in inputs {
            if let joined = waiting.last?.joined(by: input) {
                waiting[waiting.count - 1] = joined
            } else {
                waiting.append(input)
            }
        }
        guard waiting.count <= Self.mostWaiting else {
            end(.lost("The connection to your computer dropped."))
            return
        }
        send()
    }

    /// His words, in pieces the server takes; one key with `modifiers` held is a shortcut, whole words are only typed.
    public func type(_ text: String, holding modifiers: [ComputerScreen.Modifier] = []) {
        if let shortcut = ComputerScreen.Input.shortcut(text, modifiers) {
            act([shortcut])
            return
        }
        var rest = Substring(text)
        var pieces: [ComputerScreen.Input] = []
        while !rest.isEmpty {
            var piece = rest.prefix(Self.longestText)
            // The server counts UTF-16, where one character can be many.
            while piece.utf16.count > Self.longestText, piece.count > 1 { piece = piece.prefix(piece.count / 2) }
            pieces.append(.text(String(piece)))
            rest = rest[piece.endIndex...]
        }
        act(pieces)
    }

    public func show(display: UInt32) {
        guard phase == .live, display != screen?.display || screen?.isPhoneScreen == true || pendingPhoneScreen != nil
        else { return }
        pendingPhoneScreen = nil
        asked.display = display
        asked.phoneScreen = nil
        send()
    }

    /// Switches to a temporary portrait virtual display matching the iPhone's shape (macOS only).
    public func showPhoneScreen(width: Double, height: Double) {
        guard phase == .live, screen?.supportsPhoneScreen == true else { return }
        let spec = ComputerScreen.PhoneScreen.clamped(width: width, height: height)
        if pendingPhoneScreen == spec { return }
        pendingPhoneScreen = spec
        asked.phoneScreen = spec
        asked.display = nil
        send()
    }

    // MARK: Clipboard

    /// Pulls the current computer clipboard text; never breaks or stalls the live video stream.
    public func copyFromComputer() async -> ClipboardCopyOutcome {
        guard phase == .live, let view else { return .failed("Your computer’s screen is no longer open here.") }
        do {
            let content = try await api.readComputerClipboard(view: view)
            clipboardPreview = content.summary
            updateNeeded = nil
            switch content.kind {
            case .text:
                if let text = content.text, !text.isEmpty { return .text(text) }
                clipboardPreview = .init(kind: .empty)
                return .empty
            case .empty: return .empty
            case .image: return .image
            case .tooLarge: return .tooLarge
            }
        } catch {
            return needsUpdate(error, in: view) ? .needsUpdate : .failed(MCPError.of(error).reason)
        }
    }

    /// Writes `text` (from iPhone's clipboard, read on tap only) to the computer's clipboard and triggers paste when
    /// `screen.canControl` is true. Never breaks or stalls the live video stream.
    public func pasteToComputer(_ text: String) async -> ClipboardPasteOutcome {
        guard !text.isEmpty else { return .empty }
        guard text.utf8.count <= ComputerScreen.clipboardMaxBytes else { return .tooLarge }
        guard phase == .live, let view else { return .failed("Your computer’s screen is no longer open here.") }
        do {
            try await api.writeComputerClipboard(.init(view: view, text: text))
            clipboardPreview = .init(kind: .text, preview: ComputerScreen.clipboardPreview(of: text))
            updateNeeded = nil
            if screen?.canControl == true {
                let modifier: ComputerScreen.Modifier = screen?.isWindows == true ? .control : .command
                act([.key("v", [modifier])])
                return .pasted
            }
            return .copiedOnly
        } catch {
            return needsUpdate(error, in: view) ? .needsUpdate : .failed(MCPError.of(error).reason)
        }
    }

    /// Types parts of his card into the page he sees; `isTapped`: the one part, into the field he tapped.
    public func fillCard(_ parts: [ComputerScreen.CardPart], isTapped: Bool) async -> CardFillOutcome {
        guard phase == .live, let view else { return .failed("Your computer’s screen is no longer open here.") }
        do {
            let filled = try await api.fillCard(.init(view: view, parts: parts, isTapped: isTapped ? true : nil))
            updateNeeded = nil
            return .filled(filled)
        } catch {
            return needsUpdate(error, in: view) ? .needsUpdate : .failed(MCPError.of(error).reason)
        }
    }

    /// What his clipboard or card tap came to: words stand in place of the last ones, nil leaves none.
    public func say(_ words: String?) {
        guard let words, phase == .live else {
            problem = nil
            return
        }
        noticeCount += 1
        (problem, updateNeeded) = (Notice(id: noticeCount, message: words), nil)
    }

    /// The cards `saved` holds now; nil, and said here, when they couldn't be read, which is not none.
    public func read(_ saved: SavedCards) -> [SavedCard]? {
        let cards = saved.available()
        say(cards == nil ? "Couldn’t read your saved cards. Try again." : nil)
        return cards
    }

    /// Whether his computer is proven too old for what he tapped; shown only while `asked` is still the view here.
    private func needsUpdate(_ error: any Error, in asked: String) -> Bool {
        let words: String? = if case .needsUpdate(let why) = MCPError.of(error) { why } else { nil }
        if asked == view {
            updateNeeded = words
            if words != nil { problem = nil }
        }
        return words != nil
    }

    /// Best-effort refresh of the menu preview line (useful on Windows where the helper doesn't push frame 8).
    private func refreshClipboardPreview() {
        guard clipboardRefresh == nil, let view else { return }
        clipboardRefresh = Task { [weak self, api] in
            do {
                let content = try await api.readComputerClipboard(view: view)
                if !Task.isCancelled { self?.clipboardPreview = content.summary }
            } catch {
                // Best-effort preview refresh; leave the current preview untouched on error.
            }
        }
    }

    // MARK: The stream

    private var isOver: Bool {
        switch phase {
        case .connecting, .live: false
        case .ended, .unknownPhone, .needsUpdate, .lost: true
        }
    }

    private func hear(_ heard: ComputerScreen.Heard) {
        guard !isOver else { return }
        switch heard {
        case .opened(let id): view = id
        case .fillsCard: canFillCard = true
        case .screen(let shown):
            // What his hands did on the display before is dropped, but never a button let go: the computer may hold it.
            waiting.removeAll { $0.kind != .button || $0.isDown == true }
            if shown.isPhoneScreen { pendingPhoneScreen = nil }
            (screen, isOutOfReach) = (shown, false)
            _ = draw?(heard)
            if clipboardPreview == nil { refreshClipboardPreview() }
        case .format: _ = draw?(heard)
        case .picture(let picture):
            let didDraw = draw?(heard) != false
            if !didDraw { asked.refresh = true }
            drawn = picture.seq
            acknowledgeSoon()
            if didDraw {
                startupAttempt = 0
                if screen != nil, phase == .connecting { phase = .live }
            }
        case .outOfReach(let isOut): isOutOfReach = isOut
        case .clipboard(let preview): clipboardPreview = preview
        case .notice(let message):
            pendingPhoneScreen = nil
            noticeCount += 1
            notice = Notice(id: noticeCount, message: message)
        case .ended(.expired) where drawn != nil:
            // Only his token ran out: the next call brings a fresh one.
            open()
        case .ended(.failed) where retryBeforeFirstFrame():
            break
        case .ended(let why): end(.ended(why))
        }
    }

    /// Retries transient startup glitches (capture `.ended(.failed)` or pre-frame transport drops) while staying
    /// calmly in `.connecting` until a frame actually renders.
    private func retryBeforeFirstFrame() -> Bool {
        guard phase == .connecting, startupAttempt < Self.startupRetries else { return false }
        startupAttempt += 1
        let delay = Self.retryAfter * startupAttempt
        stop()
        phase = .connecting
        retrySoon = Task { [weak self, wait] in
            do { try await wait(delay) } catch { return }
            guard !Task.isCancelled, let self, self.phase == .connecting else { return }
            self.retrySoon = nil
            self.openStream()
        }
        return true
    }

    private func acknowledgeSoon() {
        guard ackSoon == nil else { return }
        ackSoon = Task { [weak self, wait] in
            try? await wait(Self.ackEvery)
            guard !Task.isCancelled, let self else { return }
            self.ackSoon = nil
            self.send()
        }
    }

    private func end(_ phase: Phase) {
        stop()
        self.phase = phase
    }

    private func stop() {
        for task in [reading, retrySoon, sending, ackSoon, clipboardRefresh] { task?.cancel() }
        (reading, retrySoon, sending, ackSoon, clipboardRefresh) = (nil, nil, nil, nil, nil)
        (screen, canFillCard, updateNeeded, problem) = (nil, false, nil, nil)
        (view, batches, waiting, asked, pendingPhoneScreen, drawn, acked, clipboardPreview, notice) = (
            nil, 0, [], (nil, nil, false), nil, nil, nil, nil, nil
        )
    }

    // MARK: Batches

    /// What there is to say, or nil.
    private func next() -> ComputerScreen.Batch? {
        guard
            let view,
            !waiting.isEmpty || asked.display != nil || asked.phoneScreen != nil || asked.refresh || drawn != acked
        else { return nil }
        batches += 1
        var batch = ComputerScreen.Batch(view: view, batch: batches)
        if drawn != acked { (batch.ack, acked) = (drawn, drawn) }
        if let phoneScreen = asked.phoneScreen {
            batch.phoneScreen = phoneScreen
        } else if let display = asked.display {
            batch.showDisplay = display
        } else if !waiting.isEmpty {
            batch.display = screen?.display
            var (count, words) = (0, 0)
            while count < min(waiting.count, Self.mostInputs), words <= Self.mostWords {
                words += waiting[count].text?.utf16.count ?? 0
                count += 1
            }
            batch.inputs = Array(waiting.prefix(count))
            waiting.removeFirst(count)
        }
        if asked.refresh { batch.refresh = true }
        asked = (nil, nil, false)
        return batch
    }

    /// One batch at a time, so they arrive in order and a slow link gathers his moves instead of queueing them.
    private func send() {
        guard sending == nil, view != nil else { return }
        sending = Task { [weak self] in
            while !Task.isCancelled, let batch = self?.next() {
                guard await self?.deliver(batch) == true else { return }
            }
            guard !Task.isCancelled else { return }
            self?.sending = nil
        }
    }

    /// The same batch, asked again while its answer was lost; false once this view is over.
    private func deliver(_ batch: ComputerScreen.Batch) async -> Bool {
        for attempt in 1...Self.tries {
            do {
                try await api.sendComputerScreenInput(batch)
                return !Task.isCancelled
            } catch {
                guard !Task.isCancelled else { return false }
                // The view is over there: its stream says why.
                if case .refused = MCPError.of(error) { return false }
                guard attempt < Self.tries else {
                    end(Self.phase(after: MCPError.of(error)))
                    return false
                }
                try? await wait(Self.retryAfter)
                guard !Task.isCancelled else { return false }
            }
        }
        return false
    }
}
