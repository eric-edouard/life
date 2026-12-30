import Foundation
#if os(iOS)
    import AVFoundation
    import os
#endif

/// The app's one audio session: the clip player and a dictation take turns at it. A lease is a turn. A new lease ends
/// the holder before it, and only the newest lease lets the session go, so a late `stop()` of a player never closes
/// the microphone a dictation opened after it.
@MainActor
public final class AudioSessionOwner {
    /// `silentFilm` is a picture with no sound, floating over other apps: his music goes on.
    public enum Use: Sendable { case playback, recording, conversation, silentFilm }

    public struct Lease: Equatable, Sendable {
        let id: Int
        public let use: Use
    }

    /// Sets the session up for a use, or lets it go (`nil`).
    private let apply: @Sendable (Use?) throws -> Void
    private var current: (lease: Lease, end: @MainActor () -> Void)?
    private var taken = 0
    private static let audioQueue = DispatchQueue(label: "app.life.audio-session", qos: .userInitiated)

    /// Whether the app currently holds the audio session for microphone recording (dictation, voice sample, or live voice).
    public var isRecording: Bool { current?.lease.use == .recording || current?.lease.use == .conversation }

    @preconcurrency public init(apply: @escaping @Sendable (Use?) throws -> Void) { self.apply = apply }

    /// Ends the holder before (its `end`), then sets the session up for `use`, with no let-go between. `end` is told
    /// when a newer lease or an interruption takes the session; a failed set-up leaves no holder.
    public func take(_ use: Use, end: @escaping @MainActor () -> Void) throws -> Lease {
        let before = current
        current = nil
        before?.end()
        taken += 1
        let id = taken
        do {
            try apply(use)
        } catch {
            try? apply(nil)
            throw error
        }
        let lease = Lease(id: id, use: use)
        current = (lease, end)
        return lease
    }

    /// Off-main-thread variant of `take(_:end:)` so `AVAudioSession.setCategory` / `setActive(true)` never blocks
    /// UI animations during dictation start.
    @preconcurrency public func takeAsync(_ use: Use, end: @escaping @MainActor () -> Void) async throws -> Lease {
        let before = current
        current = nil
        before?.end()
        taken += 1
        let id = taken
        let apply = self.apply
        do {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, any Error>) in
                Self.audioQueue.async {
                    do {
                        try apply(use)
                        cont.resume()
                    } catch {
                        try? apply(nil)
                        cont.resume(throwing: error)
                    }
                }
            }
        } catch {
            throw error
        }
        let lease = Lease(id: id, use: use)
        // If a newer take/takeAsync started while this one was awaiting, leave `current` for the newer holder so
        // this stale lease's subsequent `releaseAsync` never deactivates the newer lease's session.
        if taken == id {
            current = (lease, end)
        }
        return lease
    }

    /// Lets the session go, unless a newer lease holds it.
    public func release(_ lease: Lease) {
        guard current?.lease == lease, taken == lease.id else { return }
        current = nil
        try? apply(nil)
    }

    /// Off-main-thread variant of `release(_:)` so `AVAudioSession.setActive(false)` never hitches UI on stop.
    public func releaseAsync(_ lease: Lease) async {
        guard current?.lease == lease, taken == lease.id else { return }
        current = nil
        let apply = self.apply
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            Self.audioQueue.async {
                try? apply(nil)
                cont.resume()
            }
        }
    }

    /// The session went inactive. The system taking it (a call, Siri) ends the holder's turn; the app's own let-go,
    /// which can arrive after a newer lease took the session, ends nothing.
    public func sessionBecameInactive(byApp: Bool) {
        guard !byApp, let holder = current else { return }
        holder.end()
        release(holder.lease)
    }
    /// Unplugged or disconnected headphones end an active live voice conversation.
    public func routeBecameUnavailable() {
        guard let holder = current, holder.lease.use == .conversation else { return }
        holder.end()
        release(holder.lease)
    }
}

#if os(iOS)
    extension AudioSessionOwner {
        /// The app's owner of `AVAudioSession.sharedInstance()`. The system taking it (a call, Siri) ends the holder.
        public static let shared: AudioSessionOwner = {
            let owner = AudioSessionOwner { use in
                let session = AVAudioSession.sharedInstance()
                switch use {
                // `.playback` plays through the ring/silent switch, which mutes the default `.soloAmbient`.
                case .playback?: try session.setCategory(.playback, mode: .spokenAudio)
                case .silentFilm?: try session.setCategory(.playback, mode: .moviePlayback, options: .mixWithOthers)
                case .recording?:
                    try session.setCategory(.record, mode: .measurement)
                    // iOS mutes every haptic while the microphone is open unless asked not to: the tap that stops a
                    // dictation was never felt. Refused, the recording still goes on.
                    do {
                        try session.setAllowHapticsAndSystemSoundsDuringRecording(true)
                    } catch {
                        Logger(subsystem: "app.life", category: "audio-session")
                            .error("Haptics stay off while recording: \(error.localizedDescription, privacy: .public)")
                    }
                case .conversation?:
                    var options: AVAudioSession.CategoryOptions = [
                        .defaultToSpeaker, .allowBluetoothHFP, .allowBluetoothA2DP,
                    ]
                    #if !targetEnvironment(macCatalyst)
                        if #available(iOS 26.0, *) {
                            options.insert(.bluetoothHighQualityRecording)
                        }
                    #endif
                    try session.setCategory(.playAndRecord, mode: .voiceChat, options: options)
                    do {
                        try session.setAllowHapticsAndSystemSoundsDuringRecording(true)
                    } catch {
                        Logger(subsystem: "app.life", category: "audio-session")
                            .error(
                                "Haptics stay off during conversation: \(error.localizedDescription, privacy: .public)"
                            )
                    }
                case nil: try session.setActive(false, options: .notifyOthersOnDeactivation)
                }
                if use != nil { try session.setActive(true) }
            }
            // iOS 27 announces any deactivation; before it only the system's taking is: an interruption beginning.
            let name: Notification.Name =
                if #available(iOS 27.0, *) {
                    AVAudioSession.didBecomeInactiveNotification
                } else {
                    AVAudioSession.interruptionNotification
                }
            _ = NotificationCenter.default.addObserver(
                forName: name, object: AVAudioSession.sharedInstance(), queue: .main
            ) { note in
                let byApp: Bool
                if #available(iOS 27.0, *) {
                    let context =
                        note.userInfo?[AVAudioSession.deactivationContextKey] as? AVAudioSession.DeactivationContext
                    byApp = context?.source == .app
                } else {
                    let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt)
                        .flatMap(AVAudioSession.InterruptionType.init(rawValue:))
                    guard type == .began else { return }
                    byApp = false
                }
                MainActor.assumeIsolated { owner.sessionBecameInactive(byApp: byApp) }
            }
            _ = NotificationCenter.default.addObserver(
                forName: AVAudioSession.routeChangeNotification, object: AVAudioSession.sharedInstance(), queue: .main
            ) { note in
                let reason = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt)
                    .flatMap(AVAudioSession.RouteChangeReason.init(rawValue:))
                guard reason == .oldDeviceUnavailable else { return }
                MainActor.assumeIsolated { owner.routeBecameUnavailable() }
            }
            return owner
        }()
    }
#endif
