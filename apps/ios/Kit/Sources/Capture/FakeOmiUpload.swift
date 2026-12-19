// Debug only, like `FakeOmiTransport`: compiled out of Release builds.
#if DEBUG
    import Foundation
    import PendantProtocol

    /// A simulated MCUmgr upload to a `FakeOmiTransport`: twenty steps of progress, the swap, then its restart. How it
    /// ends is `outcome`.
    @preconcurrency
    @MainActor
    public final class FakeOmiUpload: OmiImageUpload {
        public enum Outcome: String, Sendable {
            case installed, notInstalled, uploadFailed, unreachable
            /// The image is sent and the Omi swaps it in, but it stays away until the update's restart limit passed.
            case restartsLate
        }

        private let omi: FakeOmiTransport
        private let version: String
        private let outcome: Outcome
        private let clock: any Clock<Duration>
        private let step: Duration
        private let swap: Duration
        private var task: Task<Void, Never>?
        private var continuation: AsyncStream<OmiUpdateEvent>.Continuation?
        public private(set) var isCancelled = false

        /// `step`: between progress reports; `swap`: from the last byte to its restart.
        public init(
            omi: FakeOmiTransport, version: String, outcome: Outcome, clock: any Clock<Duration> = ContinuousClock(),
            step: Duration = .milliseconds(500), swap: Duration = .seconds(4)
        ) {
            self.omi = omi
            self.version = version
            self.outcome = outcome
            self.clock = clock
            self.step = step
            self.swap = swap
        }

        public func start() -> AsyncStream<OmiUpdateEvent> {
            let (events, continuation) = AsyncStream<OmiUpdateEvent>.makeStream()
            self.continuation = continuation
            let (omi, version, outcome, clock, step, swap) = (omi, version, outcome, clock, step, swap)
            task = Task {
                let total = 269_100
                for sent in 1...20 {
                    guard await Self.pause(step, on: clock) else { return }
                    if outcome == .uploadFailed, sent == 12 {
                        continuation.yield(.uploaderEnded(failed: true))
                        continuation.finish()
                        return
                    }
                    continuation.yield(.sent(bytes: total * sent / 20, of: total))
                }
                continuation.yield(.uploaded)
                // The Omi swaps the image in before it restarts.
                guard await Self.pause(swap, on: clock) else { return }
                switch outcome {
                case .installed: await omi.reportFirmware(version)
                case .unreachable: await omi.setInRange(false)
                case .restartsLate:
                    await omi.reportFirmware(version)
                    await omi.setInRange(false)
                    // Past the restart limit: the uploader is still waiting on it.
                    guard await Self.pause(OmiUpdateRun.restartLimit + .seconds(5), on: clock) else { return }
                case .notInstalled, .uploadFailed: break
                }
                await omi.restart()
                continuation.yield(.uploaderEnded(failed: false))
                continuation.finish()
            }
            return events
        }

        /// Sleeps `duration`; `false` once cancelled.
        private static func pause(_ duration: Duration, on clock: any Clock<Duration>) async -> Bool {
            do {
                try await clock.sleep(for: duration)
                return true
            } catch {
                return false
            }
        }

        /// Stops it where it is: nothing more is reported.
        public func cancel() {
            isCancelled = true
            task?.cancel()
            continuation?.finish()
        }
    }
#endif
