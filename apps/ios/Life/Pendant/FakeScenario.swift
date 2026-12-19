#if DEBUG
    import Capture
    import CaptureTypes
    import Foundation

    /// Simulated Pendant setups for the simulator. Pick one with the launch argument `-fakePendant <name>`
    /// (read through UserDefaults' argument domain) or from the diagnostic screen.
    enum FakeScenario: String, CaseIterable, Identifiable {
        case healthyRecording
        case offlineBacklog
        case paused
        case busyElsewhere
        case bluetoothOff
        case corruptPage
        case disconnectMidDrain
        /// First launch: no Pendant paired yet, so Life scans; one turns up a few seconds later.
        case neverSetUp
        /// First launch with a neighbour's pendant nearby: pairing asks which one is his.
        case severalNearby
        /// Out of reach for good: it recorded, and the phone cannot find it.
        case outOfRange
        /// Its battery is at 12 % and not charging.
        case lowBattery
        /// Its flash is full: recording has stopped and its pages are leaving it.
        case full
        /// A used pendant's first sync: hours of audio on it, drained slowly enough to watch its progress and time.
        case firstSync
        /// An Omi on firmware 3.0.21, which frees records on delivery: drained, then let go until the next sync.
        case omi
        /// First setup of an Omi on 3.0.19, 80 % battery: Life offers its update before the first sync.
        case omiOldFirmware
        /// The same at 12 %, off the charger: the update waits for power.
        case omiOldFirmwareLowBattery
        /// A paired Omi on 3.0.24: the Pendant screen's quiet update row. `-fakeOmiUpdate` picks how its update
        /// ends (`FakeOmiUpload.Outcome`).
        case omiUpdateAvailable

        static let launchKey = "fakePendant"

        var id: Self { self }

        /// The scenario chosen at launch, if any. Debug builds only; Release has no fake at all.
        static var selected: FakeScenario? {
            UserDefaults.standard.string(forKey: launchKey).flatMap(FakeScenario.init)
        }

        /// Every scenario but `neverSetUp`, `severalNearby` and the first setups of an old Omi is a Pendant paired
        /// before, like a relaunch.
        var isSetUp: Bool {
            ![.neverSetUp, .severalNearby, .omiOldFirmware, .omiOldFirmwareLowBattery].contains(self)
        }

        /// The simulated device and its Bluetooth identifier.
        func makeTransport() async -> (any PendantTransport, UUID) {
            switch self {
            case .omi, .omiOldFirmware, .omiOldFirmwareLowBattery, .omiUpdateAvailable:
                let omi = FakeOmiTransport(custody: self == .omiUpdateAvailable)
                await omi.record(600)
                if self == .omiOldFirmware || self == .omiOldFirmwareLowBattery {
                    await omi.reportFirmware("3.0.19")
                }
                await omi.setBattery(self == .omiOldFirmwareLowBattery ? 12 : 80)
                return (omi, omi.id)
            default: break
            }
            // Real firmware applies a pause or resume a moment after the command, so the pending state shows.
            let fake = FakePendantTransport(
                recordingChangeDelay: .seconds(1.5), pageInterval: self == .firstSync ? .milliseconds(40) : .zero)
            switch self {
            case .healthyRecording:
                await fake.record(pages: 20)
                await fake.setBattery(percent: 76, charging: true)
                // The firmware's sound detector: stored audio in bursts, nothing between.
                await fake.simulateVoiceActivity()
            case .offlineBacklog:
                // Out of range while it records; comes back after launch and catches up with real progress.
                await fake.setInRange(false)
                await fake.record(pages: 3000)
                Task {
                    try? await Task.sleep(for: .seconds(3))
                    await fake.setInRange(true)
                }
            case .paused:
                await fake.record(pages: 10)
                await fake.longPress()
            case .busyElsewhere:
                await fake.record(pages: 10)
                await fake.setBusyWithOtherClient(true)
            case .bluetoothOff:
                await fake.setBluetooth(.poweredOff)
            case .corruptPage:
                await fake.record(pages: 40)
                // A run of unreadable pages, which share one card.
                for index: UInt64 in 110...114 { await fake.corrupt(index: index, as: .corrupt) }
            case .disconnectMidDrain:
                await fake.record(pages: 400)
                await fake.dropLink(afterSendingPages: 150)
            case .neverSetUp:
                await fake.setInRange(false)
                await fake.record(pages: 20)
                Task {
                    try? await Task.sleep(for: .seconds(3))
                    await fake.setInRange(true)
                }
            case .severalNearby:
                await fake.record(pages: 20)
                await fake.setNeighbours([DiscoveredPendant(id: UUID(), name: "Pendant", rssi: -72)])
            case .outOfRange:
                // Heard from, then gone: its last reading (82 % battery, 12 % of its flash used) stays on the sheet.
                await fake.setTotalPages(3_000)
                await fake.record(pages: 360)
                await fake.setBattery(percent: 82, charging: false)
                Task {
                    try? await Task.sleep(for: .seconds(6))
                    await fake.setInRange(false)
                }
            case .lowBattery:
                await fake.record(pages: 20)
                await fake.setBattery(percent: 12, charging: false)
            case .full:
                await fake.setTotalPages(3_000)
                await fake.record(pages: 3_000)
            case .firstSync:
                await fake.record(pages: 6_000)
            case .omi, .omiOldFirmware, .omiOldFirmwareLowBattery, .omiUpdateAvailable:
                break
            }
            return (fake, fake.id)
        }
    }
#endif

#if DEBUG
    import Capture
    import Foundation
    import PendantProtocol

    /// A simulated MCUmgr upload to a fake Omi: about ten seconds of progress, four of installing, then its restart.
    final class FakeOmiUpload: OmiImageUpload {
        /// How it ends, from the launch argument `-fakeOmiUpdate <name>`; installed by default.
        enum Outcome: String {
            case installed, notInstalled, uploadFailed, unreachable
            static var selected: Outcome {
                UserDefaults.standard.string(forKey: "fakeOmiUpdate").flatMap(Outcome.init) ?? .installed
            }
        }

        private let omi: FakeOmiTransport
        private let version: String
        private var task: Task<Void, Never>?

        init(omi: FakeOmiTransport, version: String) {
            self.omi = omi
            self.version = version
        }

        func start() -> AsyncStream<OmiUpdateEvent> {
            let (events, continuation) = AsyncStream<OmiUpdateEvent>.makeStream()
            let outcome = Outcome.selected
            let omi = omi
            let version = version
            task = Task {
                let total = 269_100
                for step in 1...20 {
                    guard await Self.pause(.milliseconds(500)) else { break }
                    if outcome == .uploadFailed, step == 12 {
                        continuation.yield(.uploaderEnded(failed: true))
                        continuation.finish()
                        return
                    }
                    continuation.yield(.sent(bytes: total * step / 20, of: total))
                }
                continuation.yield(.uploaded)
                // The Omi swaps the image in before it restarts.
                guard await Self.pause(.seconds(4)) else { return }
                switch outcome {
                case .installed: await omi.reportFirmware(version)
                case .unreachable: await omi.setInRange(false)
                case .notInstalled, .uploadFailed: break
                }
                await omi.restart()
                continuation.yield(.uploaderEnded(failed: false))
                continuation.finish()
            }
            return events
        }

        func cancel() { task?.cancel() }

        private static func pause(_ duration: Duration) async -> Bool {
            do {
                try await Task.sleep(for: duration)
                return true
            } catch {
                return false
            }
        }
    }
#endif
