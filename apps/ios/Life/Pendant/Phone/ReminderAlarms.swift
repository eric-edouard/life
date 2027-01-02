import ActivityKit
import AlarmKit
import AppIntents
import Foundation
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI
import UIKit
import Wire

// His reminders that are alarms (docs/glossary.md, "alarm reminder"): the system's own full screen, through silent mode
// and Focus. Its Stop is Done and the one button of Life's is Later, both the answers a notification gives.

nonisolated struct ReminderAlarmMetadata: AlarmMetadata {}

struct SystemAlarmCenter: AlarmCenter {
    func isAllowed(asking: Bool) async -> Bool? {
        switch AlarmManager.shared.authorizationState {
        case .authorized: return true
        case .denied: return false
        case .notDetermined: break
        @unknown default: return nil
        }
        // iOS asks over the app in front alone. His answer isn't waited for: the other rings are set meanwhile, and the
        // next contact, once the question is gone, sets the alarms.
        if asking, await MainActor.run(body: { UIApplication.shared.applicationState == .active }) {
            Task {
                do {
                    _ = try await AlarmManager.shared.requestAuthorization()
                } catch {
                    // Still not asked: the next contact asks again.
                }
            }
        }
        return nil
    }

    func held() async -> [UUID: Bool]? {
        do {
            return Dictionary(
                uniqueKeysWithValues: try AlarmManager.shared.alarms.map { ($0.id, $0.state == .alerting) })
        } catch {
            return nil
        }
    }

    func add(_ ring: LocalRing) async -> Bool {
        let schedule: Alarm.Schedule
        if let time = ring.clockTime, let hour = time.hour, let minute = time.minute {
            let week: [Locale.Weekday] = [.monday, .tuesday, .wednesday, .thursday, .friday, .saturday, .sunday]
            let isDaily = ring.date == nil
            schedule = .relative(
                .init(time: .init(hour: hour, minute: minute), repeats: isDaily ? .weekly(week) : .never))
        } else if let date = ring.date {
            schedule = .fixed(date)
        } else {
            return false
        }
        let later = AlarmButton(
            text: LocalizedStringResource(stringLiteral: await UICopy.later), textColor: .white,
            systemImageName: "clock")
        let alert = AlarmPresentation.Alert(
            title: LocalizedStringResource(stringLiteral: ring.title), secondaryButton: later,
            secondaryButtonBehavior: .custom)
        let configuration = AlarmManager.AlarmConfiguration.alarm(
            schedule: schedule,
            attributes: AlarmAttributes<ReminderAlarmMetadata>(
                presentation: AlarmPresentation(alert: alert), tintColor: .accentColor),
            stopIntent: ReminderAlarmIntent(ring: ring, isLater: false),
            secondaryIntent: ReminderAlarmIntent(ring: ring, isLater: true))
        do {
            _ = try await AlarmManager.shared.schedule(id: ring.alarmID, configuration: configuration)
            return true
        } catch {
            // Refused, or iOS holds as many as it takes: it rings as a notification.
            return false
        }
    }

    func silence(_ ids: Set<UUID>) async {
        for id in ids {
            do {
                try AlarmManager.shared.stop(id: id)
            } catch {
                // Silent already.
            }
        }
    }

    func remove(_ ids: Set<UUID>) async {
        // Cancelling alone doesn't silence one that sounds.
        await silence(ids)
        for id in ids {
            do {
                try AlarmManager.shared.cancel(id: id)
            } catch {
                // Gone already.
            }
        }
    }
}

/// Stop or Later on a ringing alarm, run by iOS in Life's process without opening it.
struct ReminderAlarmIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Answer a Life Alarm"
    static let isDiscoverable = false
    /// How long Later puts an alarm off.
    private static let later: TimeInterval = 600

    /// The ring as its notification would keep it (`LocalRing.userInfo`), in JSON.
    @Parameter(title: "Ring") var ring: String
    @Parameter(title: "Put off") var isLater: Bool
    /// The alarm that rang, by its name in iOS.
    @Parameter(title: "Alarm") var alarm: String
    /// When the alarm sounds, for one set at its instant; zero: at `minute` of the day.
    @Parameter(title: "Time") var time: Double
    @Parameter(title: "Minute") var minute: Int
    @Dependency private var capture: CaptureStore

    init() {
        // Read by iOS, which then sets each parameter.
    }

    init(ring: LocalRing, isLater: Bool) {
        self.init()
        self.isLater = isLater
        alarm = ring.alarmID.uuidString
        time = ring.clockTime == nil ? ring.date?.timeIntervalSince1970 ?? 0 : 0
        minute = (ring.clockTime?.hour ?? 0) * 60 + (ring.clockTime?.minute ?? 0)
        do {
            self.ring = String(bytes: try JSONEncoder().encode(ring.userInfo), encoding: .utf8) ?? ""
        } catch {
            self.ring = ""
        }
    }

    /// The moment this alarm sounded: its own, or the latest time his clock read `minute`.
    private var sounded: Date? {
        guard time == 0 else { return Date(timeIntervalSince1970: time) }
        return Calendar(identifier: .gregorian).nextDate(
            after: .now, matching: DateComponents(hour: minute / 60, minute: minute % 60), matchingPolicy: .nextTime,
            direction: .backward)
    }

    @MainActor func perform() async throws -> some IntentResult {
        // Apple doesn't say the second button silences the alarm.
        if isLater, let id = UUID(uuidString: alarm) {
            do {
                try AlarmManager.shared.stop(id: id)
            } catch {
                // Silent already.
            }
        }
        let info = try JSONDecoder().decode([String: String].self, from: Data(ring.utf8))
        guard let reminder = ThreadNotification.reminder(in: info), let sounded, let pushId = info["pushId"]
        else { return .result() }
        let due = LocalRing.due(in: info, delivered: sounded)
        let answer =
            isLater
            ? ReminderAnswer(.later, to: reminder, at: .now.addingTimeInterval(Self.later), due: due)
            : ReminderAnswer(.done, to: reminder, due: due)
        let route = NotificationRoute.thread(
            pushId: pushId, entryId: nil, life: info[OwnerRequestNotification.lifeKey],
            client: info[OwnerRequestNotification.pairingKey])
        // Kept on this phone when Life is out of reach, and sent once it is back.
        if await capture.notifier.actOnThread?(.reminder(answer), route) == true {
            await capture.notifier.answered(reminder: reminder.id)
        }
        return .result()
    }
}

extension PermissionsStore {
    var alarmStatus: Status {
        switch AlarmManager.shared.authorizationState {
        case .authorized: .allowed
        case .denied: .off
        default: .notAsked
        }
    }

    /// iOS allows them until he turns them off in its Settings.
    var liveActivityStatus: Status { ActivityAuthorizationInfo().areActivitiesEnabled ? .allowed : .off }

    /// Setup's question for alarms, once; unanswered, the first alarm asks again (`SystemAlarmCenter.isAllowed`).
    func askForAlarms() async {
        guard AlarmManager.shared.authorizationState == .notDetermined else { return }
        do { _ = try await AlarmManager.shared.requestAuthorization() } catch { _ = report(error) }
    }
}
