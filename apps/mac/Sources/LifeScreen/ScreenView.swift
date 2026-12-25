import AppKit
import CoreGraphics
import IOKit.pwr_mgt
import ScreenRules

/// One view, from its start to `finish`, which every end goes through: it lets go of what his hands hold, says why, and
/// ends the process.
@MainActor final class ScreenView {
    /// This only ends a view the host lost: past the host's own limits, up to 15 s for the first picture, then 10 s for
    /// the phone's first word, each noticed within a second (`START_MS`, `hearEveryMs`).
    private static let longestSilence = 30.0
    private static let clipboardTimeout: Duration = .seconds(1)

    private let capture = Capture()
    private var hands = ScreenHand()
    private let output = DispatchQueue(label: "life-screen.output")
    private let clipboardQueue = DispatchQueue(label: "life-screen.clipboard", qos: .utility)
    private let encoder = Encoder()
    private var flow = PictureFlow()
    private var seq: UInt32 = 0
    private var turn = PictureTurn()
    private var newest: CVPixelBuffer?
    private var lastPictureAt = 0.0
    private var heardAt = ProcessInfo.processInfo.systemUptime
    private var isFinished = false
    private var clipboardChangeCount: Int?
    private var clipboardInFlight = false
    private var clipboardGen: UInt64 = 0
    private var virtualDisplay: VirtualDisplay?
    private var displaySwitch = ScreenDisplaySwitch()
    private var sign: Sign?
    private var displaysChanged: (any NSObjectProtocol)?
    private var signals: [any DispatchSourceSignal] = []

    private var now: Double { ProcessInfo.processInfo.systemUptime }

    func start() {
        for each in [SIGTERM, SIGINT] {
            signal(each, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: each, queue: .main)
            source.setEventHandler { MainActor.assumeIsolated { self.finish(.closed) } }
            source.resume()
            signals.append(source)
        }
        listen()
        guard !Self.isLocked else {
            finish(.locked)
            return
        }
        guard CGPreflightScreenCaptureAccess() else {
            // His tap on the phone asked for the screen: macOS asks him on the computer, once.
            CGRequestScreenCaptureAccess()
            finish(.permission)
            return
        }
        if !CGPreflightPostEventAccess() { CGRequestPostEventAccess() }
        sign = Sign { [weak self] in self?.finish(.stopped) }
        Self.wakeDisplay()
        encoder.taken = { [weak self] in self?.send($0) }
        encoder.dropped = { [weak self] in self?.turn.dropped() }
        encoder.failed = { [weak self] in self?.finish(.failed) }
        capture.pictured = { [weak self] in self?.pictured($0) }
        capture.ended = { [weak self] in self?.finish($0) }
        capture.shows = { [weak self] in self?.shows($0) }
        capture.show(nil)
        displaysChanged = NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, !self.displaySwitch.isPendingVirtual else { return }
                self.perform(self.hands.letGo())
                self.capture.show(self.capture.display, virtualDisplayID: self.virtualDisplay?.displayID)
            }
        }
        let beat = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.beat() }
        }
        RunLoop.main.add(beat, forMode: .common)
    }

    /// Each second: nothing on a locked screen, no view the server forgot, and a picture even when nothing moved.
    private func beat() {
        if Self.isLocked {
            finish(.locked)
            return
        }
        if now - heardAt > Self.longestSilence {
            finish(.closed)
            return
        }
        if now - lastPictureAt > 0.9, newest != nil { turn.owe() }
        sendClipboardIfChanged()
        sendIfOwed()
    }

    /// Polls `NSPasteboard` off the main actor; keeps `clipboardInFlight` set until the worker returns so a slow
    /// provider never stalls video/input or grows the queue, while a 1 s timeout bumps the generation to drop stale results.
    private func sendClipboardIfChanged() {
        guard !clipboardInFlight, !isFinished else { return }
        let previous = clipboardChangeCount
        clipboardInFlight = true
        clipboardGen &+= 1
        let gen = clipboardGen
        Task { @MainActor [weak self] in
            do { try await Task.sleep(for: Self.clipboardTimeout) } catch { return }
            guard let self, self.clipboardGen == gen, self.clipboardInFlight else { return }
            self.clipboardGen &+= 1
        }
        clipboardQueue.async { [weak self] in
            let count = Clipboard.changeCount
            let preview = count == previous ? nil : Clipboard.preview()
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.clipboardInFlight = false
                guard !self.isFinished, self.clipboardGen == gen, let preview else { return }
                self.clipboardChangeCount = count
                self.write(ScreenFrame.clipboard(preview))
            }
        }
    }

    private func shows(_ screen: ScreenFrame.Screen) {
        // A press since the switch was asked for was on the screen before: never dragged onto this one.
        perform(hands.letGo())
        if let shownID = capture.display {
            displaySwitch.didShow(shownID)
        }
        newest = nil
        turn.restart()
        encoder.fit(width: screen.width, height: screen.height)
        write(ScreenFrame.screen(screen))
        sendClipboardIfChanged()
    }

    private func pictured(_ picture: CVPixelBuffer) {
        newest = picture
        turn.owe()
        sendIfOwed()
    }

    private func sendIfOwed() {
        guard turn.isReady, !isFinished, let newest, flow.hasRoom(at: now) else { return }
        encoder.encode(
            newest, isWhole: turn.start(), bitsPerSecond: flow.bitsPerSecond, picturesASecond: flow.picturesASecond)
    }

    private func send(_ picture: Encoder.Picture) {
        turn.encoded()
        seq += 1
        if picture.isKey { write(ScreenFrame.format(picture.sets)) }
        let frame = ScreenFrame.picture(seq, isKey: picture.isKey, picture.data)
        lastPictureAt = now
        flow.sent(seq, bytes: frame.count, at: lastPictureAt)
        write(frame)
        sendIfOwed()
    }

    // MARK: His phone's lines

    /// Reads stdin on its own thread, taken one by one in the order they came; its end is the view's.
    private func listen() {
        let (lines, said) = AsyncStream.makeStream(of: ScreenLine.self)
        Thread.detachNewThread {
            while let line = readLine() {
                guard let read = try? JSONDecoder().decode(ScreenLine.self, from: Data(line.utf8)) else { continue }
                said.yield(read)
            }
            said.finish()
        }
        Task { [weak self] in
            for await line in lines { self?.take(line) }
            self?.finish(.closed)
        }
    }

    private func take(_ line: ScreenLine) {
        guard !isFinished else { return }
        heardAt = now
        if let isDirect = line.isDirect { flow.isDirect = isDirect }
        if let ack = line.ack { flow.acknowledged(ack, at: now) }
        capture.pace(longestSide: flow.longestSide, picturesASecond: flow.picturesASecond)
        if line.refresh == true {
            turn.wantWhole()
            turn.owe()
        }
        if let requested = line.phoneScreen {
            showPhoneScreen(requested)
        } else if let display = line.showDisplay {
            switch displaySwitch.requestPhysical(display) {
            case .noop: break
            case .switchTo(let target, let tearDown):
                perform(hands.letGo())
                // Bump capture's generation BEFORE destroying the virtual display so its old stream's stop callback
                // cannot end the session.
                capture.show(target)
                if tearDown { tearDownVirtualDisplay() }
            }
        } else if let inputs = line.inputs, !inputs.isEmpty {
            guard !Self.isLocked else {
                finish(.locked)
                return
            }
            // Made on a display no longer shown: it would land somewhere he did not touch.
            if let display = line.display, display == capture.display {
                let bounds = CGDisplayBounds(display)
                for input in inputs { perform(hands.acts(input, on: bounds)) }
            }
        }
        sendIfOwed()
    }

    private func showPhoneScreen(_ requested: ScreenPhoneDisplay.Spec) {
        switch displaySwitch.requestPhoneScreen(requested) {
        case .noop: return
        case .create(let spec, let hadActiveVirtual):
            perform(hands.letGo())
            let fallback = displaySwitch.lastPhysicalDisplay
            // Invalidate the active virtual stream's turn BEFORE tearing it down so its stop callback cannot end the session.
            if hadActiveVirtual { capture.invalidateTurn() }
            tearDownVirtualDisplay()
            guard let created = VirtualDisplay(spec: spec) else {
                let restore = displaySwitch.didFailVirtual() ?? fallback
                if hadActiveVirtual { capture.show(restore) }
                write(ScreenFrame.notice("Couldn’t create a phone-shaped screen."))
                return
            }
            virtualDisplay = created
            displaySwitch.didCreateVirtual(created.displayID)
            capture.show(
                created.displayID, virtualDisplayID: created.displayID, requireWanted: true, waitLimit: 3.0
            ) { [weak self] in
                guard let self, !self.isFinished else { return }
                let restore = self.displaySwitch.didFailVirtual() ?? fallback
                // Switch capture before destroying virtualDisplay so old stream stop callbacks are ignored.
                self.capture.show(restore)
                self.tearDownVirtualDisplay()
                self.write(ScreenFrame.notice("Couldn’t switch to a phone-shaped screen."))
            }
        }
    }

    private func tearDownVirtualDisplay() {
        virtualDisplay?.destroy()
        virtualDisplay = nil
    }

    private func perform(_ acts: [ScreenAct]) { for act in acts { Hands.perform(act) } }

    // MARK: Its end

    private func write(_ frame: Data) {
        output.async { [weak self] in
            do { try FileHandle.standardOutput.write(contentsOf: frame) } catch {
                Task { @MainActor [weak self] in self?.finish(.closed) }
            }
        }
    }

    private func finish(_ why: ScreenFrame.End) {
        guard !isFinished else { return }
        isFinished = true
        perform(hands.letGo())
        tearDownVirtualDisplay()
        write(ScreenFrame.end(why))
        output.async { exit(0) }
        // A reader that takes nothing holds no one here.
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.5) { exit(0) }
    }

    // MARK: The computer

    /// Locked, at the login window, or unreadable: never taken for unlocked.
    static var isLocked: Bool {
        guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return true }
        return session["CGSSessionScreenIsLocked"] as? Bool == true
            || session[kCGSessionOnConsoleKey] as? Bool != true
    }

    /// Lights the display and keeps it lit until this process ends.
    private static func wakeDisplay() {
        let why = "Life: his phone is watching this computer" as CFString
        var id = IOPMAssertionID(0)
        IOPMAssertionDeclareUserActivity(why, kIOPMUserActiveRemote, &id)
        IOPMAssertionCreateWithName(
            kIOPMAssertPreventUserIdleDisplaySleep as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn), why, &id)
    }
}

/// The sign on the computer: it is in the menu bar exactly while his phone watches, with Stop.
@MainActor private final class Sign: NSObject {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let stop: () -> Void

    init(stop: @escaping () -> Void) {
        self.stop = stop
        super.init()
        let words = "Your iPhone is watching this computer"
        item.button?.image = NSImage(
            systemSymbolName: "iphone.radiowaves.left.and.right", accessibilityDescription: words)
        item.button?.toolTip = words
        let menu = NSMenu()
        menu.addItem(withTitle: words, action: nil, keyEquivalent: "")
        menu.addItem(withTitle: "Stop", action: #selector(stopTapped), keyEquivalent: "").target = self
        item.menu = menu
    }

    @objc private func stopTapped() { stop() }
}
