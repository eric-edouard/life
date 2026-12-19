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
        /// An Omi on firmware 3.0.19, which never answers INFO: blocked until it is updated (`OmiFirmware.isTooOld`).
        case omiFirmwareTooOld

        static let launchKey = "fakePendant"

        var id: Self { self }

        /// The scenario chosen at launch, if any. Debug builds only; Release has no fake at all.
        static var selected: FakeScenario? {
            UserDefaults.standard.string(forKey: launchKey).flatMap(FakeScenario.init)
        }

        /// Every scenario but `neverSetUp` and `severalNearby` is a Pendant paired before, like a relaunch.
        var isSetUp: Bool { self != .neverSetUp && self != .severalNearby }

        /// The simulated device and its Bluetooth identifier.
        func makeTransport() async -> (any PendantTransport, UUID) {
            if self == .omi || self == .omiFirmwareTooOld {
                let omi = FakeOmiTransport()
                if self == .omiFirmwareTooOld { await omi.reportFirmware("3.0.19") }
                await omi.record(600)
                return (omi, omi.id)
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
            case .omi, .omiFirmwareTooOld:
                break
            }
            return (fake, fake.id)
        }
    }
#endif
