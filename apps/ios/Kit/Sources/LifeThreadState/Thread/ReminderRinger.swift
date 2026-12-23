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

/// Sets this phone's own reminder notifications at each contact with Life, says which it holds, and keeps his Done and
/// Later from them until Life has heard each once.
public actor ReminderRinger {
    private static let queueKey = "reminderAnswers"
    private static let planKey = "reminderPlan"
    private let api: any LifeAPI
    private let center: any RingCenter
    private let defaults: UserDefaults
    private let now: @Sendable () -> Date
    private var last: Task<Void, Never>?
    /// What Life said of his answers sent since, or why it refused, by reminder.
    private var told: [String: Result<ReminderAnswered, MCPError>] = [:]

    @preconcurrency
    public init(
        api: any LifeAPI, center: any RingCenter = SystemRingCenter(), defaults: UserDefaults = .standard,
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        (self.api, self.center, self.defaults, self.now) = (api, center, defaults, now)
    }

    /// `pushToken`: this phone's, so Life leaves it out of the push for a ring it holds.
    public func sync(paired: PairedLife?, pushToken: String? = nil) async {
        guard let paired else { return }
        await inTurn {
            do {
                try await self.replan(paired, pushToken: pushToken)
            } catch {
                // Out of reach, what is set stays set. Unpaired, nothing of that Life's may ring here.
                if MCPError.of(error) == .notPaired { await self.clear() }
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
        await center.remove(waiting: await center.waiting())
        await center.removeDeliveredRings()
        (plan, told) = ([], [:])
    }

    private func replan(_ paired: PairedLife, pushToken token: String?) async throws {
        await flush(paired)
        let isAllowed = await center.isAllowed()
        let answer = try await api.ringing(PhoneRinging(isAllowed: isAllowed, pushToken: token), for: paired.target)
        guard queue.isEmpty else { return }
        let rings = answer.plan.compactMap { ring in local(ring, paired).map { (ring, $0) } }
        // Only those no longer planned: emptied first, a phone stopped half way would ring nothing. An add replaces.
        // One due about now stays, planned or not: removed a moment early it would never sound.
        let imminent = plan.filter { ring in
            ring.repeats == nil && !answer.gone.contains(ring.id)
                && Date(wire: ring.at).map { abs($0.timeIntervalSince(now())) < 60 } == true
        }
        let staying = Set(rings.map { $0.1.identifier } + imminent.compactMap { local($0, paired)?.identifier })
        await center.remove(waiting: await center.waiting().filter { !staying.contains($0) })
        let waitingBefore = Set(await center.waiting())
        for (planned, ring) in rings {
            // Its moment passed: added again it sounds at once, a second time.
            if case .at(let date) = ring.trigger, date <= now() { continue }
            // Added again, a minute repeat starts its countdown over. Its ring number goes up each minute: no change.
            if ring.trigger == .everyMinute, waitingBefore.contains(ring.identifier),
                plan.contains(where: { $0.id == planned.id && $0.revision == planned.revision && $0.repeats == .minute }
                )
            {
                continue
            }
            await center.add(ring)
        }
        await center.removeDelivered(reminders: Set(answer.gone))
        // The last ring of each reminder no longer planned: a Later made after it sounded is built from it.
        let planned = Set(answer.plan.map(\.id))
        let left = plan.filter { !planned.contains($0.id) && !answer.gone.contains($0.id) }
        plan = answer.plan + Dictionary(left.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last }).values
        guard isAllowed else { return }
        // Only what iOS took is held, and what it sounded a moment ago: that one Life must not push again.
        let sounded = imminent.filter { Date(wire: $0.at).map { $0 <= now() } == true }
            .compactMap { local($0, paired)?.identifier }
        let waiting = Set(await center.waiting()).union(sounded)
        let held = rings.filter { waiting.contains($0.1.identifier) }.map { HeldRing($0.0) }
        _ = try await api.ringing(PhoneRinging(isAllowed: true, held: held, pushToken: token), for: paired.target)
    }

    private func local(_ ring: PhoneRing, _ paired: PairedLife) -> LocalRing? {
        LocalRing(ring, life: paired.origin.absoluteString, client: paired.clientID)
    }

    /// The times it was to ring again for the answered one go; a Later is set for its moment.
    private func apply(_ answer: ReminderAnswer, paired: PairedLife) async {
        // A tap in the app names no time: every ring of it that was due by now.
        let due = answer.due.flatMap(Date.init(wire:))
        let answered = plan.filter { ring in
            guard ring.id == answer.id, ring.repeats == nil, let time = Date(wire: ring.due) else { return false }
            return due.map { abs(time.timeIntervalSince($0)) < 60 } ?? (time.timeIntervalSinceNow < 60)
        }
        await center.remove(waiting: answered.compactMap { local($0, paired)?.identifier })
        guard answer.answer == .later, let at = answer.at, let ring = plan.first(where: { $0.id == answer.id }),
            let later = local(ring.later(at: at), paired)
        else { return }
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

    /// The rings last set, for what this phone does of an answer with Life out of reach.
    private var plan: [PhoneRing] {
        get { Self.decoded(defaults.data(forKey: Self.planKey)) }
        set { defaults.set(Self.encoded(newValue), forKey: Self.planKey) }
    }

    private static func encoded(_ value: some Encodable) -> Data? {
        do {
            return try JSONEncoder().encode(value)
        } catch {
            assertionFailure("Reminders can't be kept: \(error)")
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
        content.sound = .default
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
