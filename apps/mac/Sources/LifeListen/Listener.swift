import AVFoundation
import CoreGraphics
import Foundation
import ListenRules
import ScreenCaptureKit

/// Waits for a call, captures it, waits again. One beat a second.
@MainActor final class Listener {
    /// How long it stays without permission: a grant given meanwhile reaches a new process alone, which Life starts.
    private static let waitsForPermission = 60

    private var gate = CallGate()
    private var capture: CallCapture?
    /// He stopped the recording in macOS' own menu: this call is left alone to its end.
    private var isRefused = false
    private var said: ListenFrame.State?
    /// Why the last capture ended, until one is heard: a failure tried again every second is one log line.
    private var failure: String?
    /// He allowed the microphone; refused, calls are heard from the computer's side alone.
    private var usesMicrophone = false
    /// The last capture failed for want of a microphone.
    private var lacksMicrophone = false
    private var sleep = SleepWatch()
    private let started = (continuous: ContinuousClock.now, suspending: SuspendingClock.now)

    func run() async {
        guard await isAllowed() else {
            say(.notAllowed)
            try? await Task.sleep(for: .seconds(Self.waitsForPermission))
            exit(0)
        }
        while true {
            await beat()
            try? await Task.sleep(for: .seconds(1))
        }
    }

    /// Life is done with it: what it has goes out, then it leaves.
    func leave() async {
        await end()
        exit(0)
    }

    /// Asks macOS once for each; it shows its question the first time only. Life starts this helper only when he turned
    /// listening on. Screen Recording gives the computer's sound: without it there is no call to keep.
    private func isAllowed() async -> Bool {
        usesMicrophone = await AVCaptureDevice.requestAccess(for: .audio)
        return CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess()
    }

    private func beat() async {
        gate.see(AudioUses.now(), own: getpid(), at: ProcessInfo.processInfo.systemUptime)
        let asleep = started.continuous.duration(to: .now) - started.suspending.duration(to: .now)
        if sleep.sleptSinceLast(asleep: asleep) { await end() }
        if !gate.isCall {
            (isRefused, lacksMicrophone, failure) = (false, false, nil)
            await end()
        } else if let capture {
            capture.followMicrophone()
        } else if !isRefused {
            await begin()
        }
        // A microphone he refused is his choice, not a trouble to report.
        let isMuted = usesMicrophone && (capture.map { !$0.hasMicrophone } ?? lacksMicrophone)
        // A capture that did not start is still held until it is closed: it heard nothing.
        say(isMuted ? .noMicrophone : capture == nil || failure != nil ? .waiting : .listening)
    }

    private func begin() async {
        // Turned on in System Settings since: the next call has his side too.
        usesMicrophone = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
        do {
            let capture = try CallCapture(usesMicrophone: usesMicrophone) {
                Self.write($0)
            } ended: { [weak self] in
                self?.stopped($0)
            }
            self.capture = capture
            try await capture.start()
            (lacksMicrophone, failure) = (false, nil)
        } catch { stopped(error) }
    }

    private func end() async {
        let last = capture
        capture = nil
        await last?.stop()
    }

    /// A capture that failed or was stopped: what it heard is kept, and the next beat tries again unless he stopped it.
    private func stopped(_ error: any Error) {
        isRefused = (error as? SCStreamError)?.code == .userStopped
        lacksMicrophone = (error as? CallCapture.Failure) == .noMicrophone
        if failure != "\(error)" {
            FileHandle.standardError.write(Data("life-listen: capture ended: \(error)\n".utf8))
        }
        failure = "\(error)"
        Task { await end() }
    }

    private func say(_ state: ListenFrame.State) {
        guard state != said else { return }
        said = state
        Self.write(ListenFrame.state(state))
    }

    private static func write(_ frame: Data) {
        // Life gone: nobody left to hear for.
        do { try FileHandle.standardOutput.write(contentsOf: frame) } catch { exit(0) }
    }
}
