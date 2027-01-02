import Foundation
import LifeTransport
import LifeWire
import UserNotifications
import Wire

/// The notification center as the ringer uses it: only its own notifications (`LocalRing.prefix`).
public protocol RingCenter: Sendable {
    func isAllowed() async -> Bool
    /// The identifiers waiting to sound.
    func waiting() async -> [String]
    func add(_ ring: LocalRing) async
    func remove(waiting identifiers: [String]) async
    func removeDelivered(reminders: Set<String>) async
    /// Every delivered one of this phone's own.
    func removeDeliveredRings() async
}

/// The system's alarms as the ringer uses them: Life sets none but reminders.
public protocol AlarmCenter: Sendable {
    /// Whether he lets Life set alarms; nil: iOS has not asked him. `asking`: have it ask now, with Life in front,
    /// without waiting for his answer.
    func isAllowed(asking: Bool) async -> Bool?
    /// Every alarm iOS holds, true for one sounding now; nil: they couldn't be read.
    func held() async -> [UUID: Bool]?
    /// Whether iOS took it.
    func add(_ ring: LocalRing) async -> Bool
    /// Takes them away, one sounding too.
    func remove(_ ids: Set<UUID>) async
    /// Stops the sound of sounding ones; one that repeats stays set.
    func silence(_ ids: Set<UUID>) async
}

/// A device without alarms: every ring is a notification.
public struct NoAlarms: AlarmCenter {
    public init() { /* Public, for the ringer’s default. */  }
    public func isAllowed(asking _: Bool) async -> Bool? { nil }
    public func held() async -> [UUID: Bool]? { [:] }
    public func add(_: LocalRing) async -> Bool { false }
    public func remove(_: Set<UUID>) async { /* It holds none. */  }
    public func silence(_: Set<UUID>) async { /* It holds none. */  }
}

/// Sets this phone's own reminder alarms and notifications at each contact with Life, says which it holds, and keeps his Done and
/// Later from them until Life has heard each once.
public actor ReminderRinger {
    private static let queueKey = "reminderAnswers"
    private static let planKey = "reminderPlanToSet"
    private static let pastKey = "reminderPlan"
    private static let alarmsKey = "reminderAlarms"
    private static let minuteSoundsKey = "reminderMinuteSounds"
    private let api: any RemindersLifeAPI & NotificationSoundsLifeAPI
    private let center: any RingCenter
    private let alarms: any AlarmCenter
    private let sounds: NotificationSounds?
    private let defaults: UserDefaults
    private let now: @Sendable () -> Date
    private var last: Task<Void, Never>?
    /// What Life said of his answers sent since, or why it refused, by reminder.
    private var told: [String: Result<ReminderAnswered, MCPError>] = [:]

    @preconcurrency
    public init(
        api: any RemindersLifeAPI & NotificationSoundsLifeAPI, center: any RingCenter = SystemRingCenter(),
        alarms: any AlarmCenter = NoAlarms(),
        sounds: NotificationSounds? = nil, defaults: UserDefaults = .standard,
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        (self.api, self.center, self.defaults, self.now) = (api, center, defaults, now)
        (self.alarms, self.sounds) = (alarms, sounds)
    }

    /// `pushToken`: this phone's, so Life leaves it out of the push for a ring it holds.
    public func sync(paired: PairedLife?, pushToken: String? = nil) async {
        guard let paired else { return }
        await inTurn {
            do {
                try await self.replan(paired, pushToken: pushToken)
            } catch {
                // Out of reach, refused, or unreadable Keychain: the kept plan stays set, unreported.
                // Only Forget or pairing again clears it (`forget()`).
                await self.resetKept(paired)
            }
        }
    }

    /// The pairing is gone: nothing of that Life's rings here. His unsent answers wait for the computer paired
    /// next. Not `sync(paired: nil)`, which is also a phone whose protected files can't be read yet.
    func forget() async {
        await inTurn { await self.clear() }
    }

    /// His Done or Later, from a notification or the app: it stands on this phone at once, and goes to Life now or when
    /// it is back. What Life said of it; nil while it is kept to send. Throws Life's refusal.
    public func answer(_ answer: ReminderAnswer, paired: PairedLife) async throws -> ReminderAnswered? {
        told[answer.id] = nil
        queue += [answer]
        await apply(answer, paired: paired)
        await inTurn { await self.flush(paired) }
        return try told.removeValue(forKey: answer.id)?.get()
    }

    /// One at a time: a second contact waits for the first.
    private func inTurn(_ work: @escaping @Sendable () async -> Void) async {
        let before = last
        let next = Task {
            await before?.value
            await work()
        }
        last = next
        await next.value
    }

    private func clear() async {
        sounds?.clear()
        await center.remove(waiting: await center.waiting())
        await center.removeDeliveredRings()
        let set = Set(alarmsSet.keys.compactMap(UUID.init(uuidString:)))
        await alarms.remove(set.union(await alarms.held()?.keys.map(\.self) ?? []))
        (plan, past, alarmsSet, told, minuteSounds) = ([], [], [:], [:], [:])
    }

    private func resetKept(_ paired: PairedLife) async {
        guard !plan.isEmpty else { return }
        _ = await set(plan.compactMap { ring in local(ring, paired).map { (ring, $0) } }, gone: [], paired)
    }

    private func replan(_ paired: PairedLife, pushToken token: String?) async throws {
        await flush(paired)
        let isAllowed = await center.isAllowed()
        // Said at every contact, so a refusal he has lifted stops being told. Never asked for here.
        let isRefused = await alarms.isAllowed(asking: false).map { !$0 }
        let answer = try await api.ringing(
            PhoneRinging(isAllowed: isAllowed, pushToken: token, isAlarmRefused: isRefused), for: paired.target)
        guard queue.isEmpty else { return }
        let rings = answer.plan.compactMap { ring in local(ring, paired).map { (ring, $0) } }
        guard let (held, isAlarmAllowed) = await set(rings, gone: answer.gone, paired) else { return }
        await center.removeDelivered(reminders: Set(answer.gone))
        // The last ring of each reminder no longer planned: a Later made after it sounded is built from it.
        let planned = Set(answer.plan.map(\.id))
        let left = (past + plan).filter { !planned.contains($0.id) && !answer.gone.contains($0.id) }
        past = Array(Dictionary(left.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last }).values)
        plan = answer.plan
        guard isAllowed || isAlarmAllowed != nil else { return }
        _ = try await api.ringing(
            PhoneRinging(
                isAllowed: isAllowed, held: held, pushToken: token,
                isAlarmRefused: isAlarmAllowed.map { !$0 }),
            for: paired.target)
        await bringSounds(paired)
    }

    /// Every ring is set by now: one whose sound this phone lacked is set again once it is here.
    private func bringSounds(_ paired: PairedLife) async {
        guard let sounds else { return }
        var hasNew = false
        for sound in Set(plan.compactMap { chosenSound($0, paired) }) {
            hasNew = await sounds.fetch(sound, from: api, for: paired.target, within: .seconds(60)) || hasNew
        }
        if hasNew { await resetKept(paired) }
    }

    private func chosenSound(_ ring: PhoneRing, _ paired: PairedLife) -> String? {
        sounds?.sound(own: ring.sound, kind: "reminder", for: paired.target)
    }

    /// Sets `rings` in place of all this phone had, and says which it holds and whether he lets Life set alarms. Nil,
    /// with nothing changed: iOS wouldn't say which alarms it holds.
    private func set(_ rings: [(PhoneRing, LocalRing)], gone: [String], _ paired: PairedLife) async -> (
        [HeldRing], Bool?
    )? {
        // Only those no longer planned: emptied first, a phone stopped half way would ring nothing. An add replaces.
        // One due about now stays, planned or not: removed a moment early it would never sound. Not one the new plan
        // says again for that moment and can still set, or it would sound twice.
        let imminent = plan.filter { ring in
            ring.repeats == nil && !gone.contains(ring.id)
                && Date(wire: ring.at).map { abs($0.timeIntervalSince(now())) < 60 } == true
                && !rings.contains { new, local in
                    new.id == ring.id && new.at == ring.at && local.date.map { $0 > now() } == true
                }
        }
        .compactMap { local($0, paired) }
        // One ringer a ring: what iOS takes as an alarm is no notification.
        guard let (alarmed, isAlarmAllowed) = await setAlarms(rings.map(\.1), keeping: imminent, gone: gone) else {
            return nil
        }
        let notified = rings.filter { !alarmed.contains($0.1.identifier) }
        let staying = Set(notified.map { $0.1.identifier } + imminent.map(\.identifier)).subtracting(alarmed)
        await center.remove(waiting: await center.waiting().filter { !staying.contains($0) })
        let waitingBefore = Set(await center.waiting())
        for (planned, ring) in notified {
            // Its moment passed: added again it sounds at once, a second time.
            if ring.date.map({ $0 <= now() }) == true { continue }
            // Added again, a minute repeat starts its countdown over. Its ring number goes up each minute: no change.
            if ring.trigger == .everyMinute, waitingBefore.contains(ring.identifier),
                minuteSounds[ring.identifier] == ring.soundFile,
                plan.contains(where: { $0.id == planned.id && $0.revision == planned.revision && $0.repeats == .minute }
                )
            {
                continue
            }
            await center.add(ring)
            if ring.trigger == .everyMinute { minuteSounds[ring.identifier] = ring.soundFile }
        }
        // Only what iOS took is held, and what it sounded a moment ago: that one Life must not push again.
        let sounded = imminent.filter { $0.date.map { $0 <= now() } == true }.map(\.identifier)
        let waiting = Set(await center.waiting()).union(sounded)
        let held = rings.compactMap { planned, ring in
            if alarmed.contains(ring.identifier) { return HeldRing(planned, asAlarm: true) }
            return waiting.contains(ring.identifier) ? HeldRing(planned) : nil
        }
        return (held, isAlarmAllowed)
    }

    /// Sets the alarms of `rings` and takes away every other one: the identifiers iOS holds as alarms, and whether he
    /// lets Life set them (nil: iOS has not asked him).
    private func setAlarms(_ rings: [LocalRing], keeping imminent: [LocalRing], gone: [String]) async -> (
        Set<String>, Bool?
    )? {
        let asked = rings.filter(\.isAlarm)
        let isAllowed = await alarms.isAllowed(asking: !asked.isEmpty)
        var records = alarmsSet
        let read = await alarms.held()
        // Unread, alarms he allows can't be told apart: all stays as it is.
        if read == nil, isAllowed != false, !asked.isEmpty || !records.isEmpty { return nil }
        var held = Set((read ?? [:]).keys)
        // One sounding is his to end: a plan drops a ring once passed, so its absence says nothing of him.
        let sounding = held.filter { read?[$0] == true && !gone.contains(records[$0.uuidString]?.first ?? "") }
        let wanted = isAllowed == true ? asked : []
        let due = Set(imminent.map(\.identifier))
        let staying = Set(wanted.map(\.alarmID)).union(sounding)
            .union(held.filter { due.contains(records[$0.uuidString]?.last ?? "") })
        let stale = held.subtracting(staying)
        let (again, reminders) = (Set(wanted.map(\.identifier)), Set(wanted.map(\.reminder)))
        // One that moved goes once its successor is set, so he is never left with neither. One set again for the same
        // moment goes first, or both would sound.
        let moved = stale.filter { id in
            guard let was = records[id.uuidString] else { return false }
            return reminders.contains(was[0]) && !again.contains(was[1])
        }
        await alarms.remove(stale.subtracting(moved))
        var alarmed: Set<String> = []
        for ring in wanted {
            if held.contains(ring.alarmID) {
                // Written again: an app killed between setting it and writing it down.
                records[ring.alarmID.uuidString] = [ring.reminder, ring.identifier]
                alarmed.insert(ring.identifier)
            } else if ring.date.map({ $0 <= now() }) == true {
                // Sounded a moment ago and gone from iOS, if it was set: added again it would sound a second time.
                if due.contains(ring.identifier) { alarmed.insert(ring.identifier) }
            } else if await alarms.add(ring) {
                held.insert(ring.alarmID)
                records[ring.alarmID.uuidString] = [ring.reminder, ring.identifier]
                alarmed.insert(ring.identifier)
            }
        }
        await alarms.remove(moved)
        let kept = Set(held.subtracting(stale).map(\.uuidString))
        alarmsSet = records.filter { kept.contains($0.key) }
        return (alarmed, isAllowed)
    }

    private func local(_ ring: PhoneRing, _ paired: PairedLife) -> LocalRing? {
        var local = LocalRing(ring, life: paired.origin.absoluteString, client: paired.clientID, now: now())
        local?.soundFile = sounds?.fileName(of: chosenSound(ring, paired))
        return local
    }

    /// The times it was to ring again for the answered one go; a Later is set for its moment.
    private func apply(_ answer: ReminderAnswer, paired: PairedLife) async {
        // A tap in the app names no time: every ring of it that was due by now.
        let due = answer.due.flatMap(Date.init(wire:))
        let answered = (plan + past).filter { ring in
            guard ring.id == answer.id, ring.repeats == nil, let time = Date(wire: ring.due) else { return false }
            return due.map { abs(time.timeIntervalSince($0)) < 60 } ?? (time.timeIntervalSinceNow < 60)
        }
        let gone = Set(answered.compactMap { local($0, paired)?.identifier })
        await center.remove(waiting: Array(gone))
        var records = alarmsSet
        let silenced = records.filter { gone.contains($0.value[1]) }.map(\.key)
        await alarms.remove(Set(silenced.compactMap(UUID.init(uuidString:))))
        for id in silenced { records[id] = nil }
        alarmsSet = records
        // A daily one sounding stays set for tomorrow, quiet now.
        let sounding = await alarms.held()?.filter(\.value).keys.map(\.self) ?? []
        await alarms.silence(Set(sounding.filter { records[$0.uuidString]?.first == answer.id }))
        let last = (plan + past).first { $0.id == answer.id }
        plan.removeAll { answered.contains($0) }
        past = past.filter { ring in !answered.contains { $0.id == ring.id } } + answered
        guard answer.answer == .later, let at = answer.at, let ring = last?.later(at: at),
            let later = local(ring, paired)
        else { return }
        plan.append(ring)
        if later.isAlarm, await alarms.isAllowed(asking: false) == true, await alarms.add(later) {
            alarmsSet[later.alarmID.uuidString] = [later.reminder, later.identifier]
            return
        }
        await center.add(later)
    }

    /// Sends what waits, oldest first, until Life is out of reach. What Life refuses is over: kept, it would be refused
    /// for ever and hold those behind it.
    private func flush(_ paired: PairedLife) async {
        while let next = queue.first {
            do {
                told[next.id] = .success(try await api.answerReminder(next, for: paired.target))
            } catch {
                switch MCPError.of(error) {
                case .refused, .invalidArguments: told[next.id] = .failure(MCPError.of(error))
                default: return
                }
            }
            queue = Array(queue.drop { $0 == next })
        }
    }

    /// His answers Life has not heard yet, oldest first.
    private var queue: [ReminderAnswer] {
        get { Self.decoded(defaults.data(forKey: Self.queueKey)) }
        set { defaults.set(Self.encoded(newValue), forKey: Self.queueKey) }
    }

    /// What this phone is to have set: Life's last plan, as his answers since changed it.
    private var plan: [PhoneRing] {
        get { Self.decoded(defaults.data(forKey: Self.planKey)) }
        set { defaults.set(Self.encoded(newValue), forKey: Self.planKey) }
    }

    /// Rings no longer to set, for a Later made after one sounded.
    private var past: [PhoneRing] {
        get { Self.decoded(defaults.data(forKey: Self.pastKey)) }
        set { defaults.set(Self.encoded(newValue), forKey: Self.pastKey) }
    }

    /// The alarms this phone set, by name: each one's reminder and ring identifier.
    private var alarmsSet: [String: [String]] {
        get { defaults.dictionary(forKey: Self.alarmsKey) as? [String: [String]] ?? [:] }
        set { defaults.set(newValue, forKey: Self.alarmsKey) }
    }

    /// The sound each minute repeat was set with: another one sets it again.
    private var minuteSounds: [String: String] {
        get { defaults.dictionary(forKey: Self.minuteSoundsKey) as? [String: String] ?? [:] }
        set { defaults.set(newValue, forKey: Self.minuteSoundsKey) }
    }

    private static func encoded(_ value: some Encodable) -> Data? {
        do {
            return try JSONEncoder().encode(value)
        } catch {
            assertionFailure("Reminders can’t be kept: \(error)")
            return nil
        }
    }

    /// Nothing kept, or kept by a shape this app no longer reads: nothing.
    private static func decoded<T: Decodable>(_ data: Data?) -> [T] {
        guard let data else { return [] }
        do {
            return try JSONDecoder().decode([T].self, from: data)
        } catch {
            return []
        }
    }
}

/// iOS's own center.
public struct SystemRingCenter: RingCenter, Sendable {
    public init() { /* Public, for the ringer’s default. */  }

    public func isAllowed() async -> Bool {
        let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        return status == .authorized || status == .provisional
    }

    public func waiting() async -> [String] {
        await UNUserNotificationCenter.current().pendingNotificationRequests().map(\.identifier)
            .filter { $0.hasPrefix(LocalRing.prefix) }
    }

    public func add(_ ring: LocalRing) async {
        let content = UNMutableNotificationContent()
        (content.title, content.body) = (ring.title, ring.body)
        content.sound =
            ring.soundFile.map { UNNotificationSound(named: UNNotificationSoundName($0)) } ?? .default
        content.categoryIdentifier = ThreadNotification.reminderCategory
        content.userInfo = ring.userInfo
        let request = UNNotificationRequest(identifier: ring.identifier, content: content, trigger: Self.trigger(ring))
        do {
            try await UNUserNotificationCenter.current().add(request)
        } catch {
            // Refused: not waiting, so not said to be held.
        }
    }

    public func remove(waiting identifiers: [String]) async {
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: identifiers)
    }

    public func removeDelivered(reminders: Set<String>) async {
        let center = UNUserNotificationCenter.current()
        let gone = await center.deliveredNotifications().filter {
            ThreadNotification.reminder(in: $0.request.content.userInfo).map { reminders.contains($0.id) } ?? false
        }
        center.removeDeliveredNotifications(withIdentifiers: gone.map(\.request.identifier))
    }

    public func removeDeliveredRings() async {
        let center = UNUserNotificationCenter.current()
        let mine = await center.deliveredNotifications().map(\.request.identifier)
            .filter { $0.hasPrefix(LocalRing.prefix) }
        center.removeDeliveredNotifications(withIdentifiers: mine)
    }

    private static func trigger(_ ring: LocalRing) -> UNNotificationTrigger {
        switch ring.trigger {
        case .everyMinute: UNTimeIntervalNotificationTrigger(timeInterval: 60, repeats: true)
        // No time zone in the components: the phone's, whatever it is then.
        case .daily(let time): UNCalendarNotificationTrigger(dateMatching: time, repeats: true)
        case .wall(let time): UNCalendarNotificationTrigger(dateMatching: time, repeats: false)
        case .at(let date):
            UNTimeIntervalNotificationTrigger(timeInterval: max(1, date.timeIntervalSinceNow), repeats: false)
        }
    }
}
