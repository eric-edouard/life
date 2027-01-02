import Foundation
import LifeNavigation
import LifeTransport
import LifeWire
import MacLink
import Observation

/// Unlocking his computer from this iPhone: what it holds for the computer paired now, the try under way, and how the
/// last one went. The rules are Kit's (`UnlockResult`, `UnlockMemory`); the password itself is only `MacPassword`'s.
@preconcurrency @MainActor @Observable
public final class UnlockStore {
    public enum Phase: Equatable, Sendable {
        case idle, looking, confirming
        case sending(isSlow: Bool)
        case unlocked

        /// Over the round keys.
        public var isSending: Bool {
            if case .sending = self { true } else { false }
        }

        public var caption: String? {
            switch self {
            case .idle: nil
            case .looking: "Waking your computer…"
            case .confirming: PhoneBiometry.current.prompt
            case .sending(isSlow: false): "Unlocking…"
            case .sending: "Still unlocking…"
            case .unlocked: "Unlocked"
            }
        }
    }

    /// Marks when a settings read began talking to the computer, so a read started before a save never undoes it.
    public struct ReadToken: Equatable, Sendable {
        fileprivate let revision: UInt64
        fileprivate let link: String?
    }

    /// What a biometric check for saving came to.
    public enum Look: Equatable, Sendable { case passed, cancelled, locked }

    /// What keeping a password came to.
    public enum Saved: Equatable, Sendable {
        case kept, cancelled, biometryLocked, notKept
        /// The computer's switch wouldn't go on, and why.
        case refused(String)
    }

    /// What only the app can ask of this iPhone: biometrics and a tap back.
    public struct Device: Sendable {
        let hasBiometry: (@MainActor @Sendable () -> Bool)?
        let look: @Sendable (String) async -> Look
        /// True: it opened.
        let feel: @MainActor @Sendable (Bool) -> Void

        @preconcurrency public init(
            hasBiometry: (@MainActor @Sendable () -> Bool)? = nil, look: @escaping @Sendable (String) async -> Look,
            feel: @escaping @MainActor @Sendable (Bool) -> Void = { _ in /* none here */ }
        ) {
            (self.hasBiometry, self.look, self.feel) = (hasBiometry, look, feel)
        }
    }

    /// Past this a try reads as slow.
    private static let slow = Duration.seconds(3)
    /// How long "Unlocked" stays, and how long a busy computer is waited out before he may tap again.
    private let unlockedFor: Duration
    private let busyFor: Duration
    /// Ends the phase by itself; nothing is sent.
    private var settling: Task<Void, Never>?
    /// One `UnlockMemory` per computer's link id.
    private static let memoryKey = "unlock.memory"

    public private(set) var phase = Phase.idle
    /// What went wrong, until he takes its one way on or leaves.
    public private(set) var trouble: UnlockTrouble?
    /// Something only the computer can allow or take away, for the sheet to show.
    public var gate: UnlockResult.Shows?
    public private(set) var memory = UnlockMemory()
    public private(set) var link: String?
    /// A tap on Unlock waits for the sheet: it closes once the password is kept, and the unlock goes on.
    public var isAwaitingPassword = false
    private let defaults: UserDefaults
    /// The computer's password, one item shared with "Run once".
    private let passwords: MacPassword
    private let device: Device
    /// Monotonic revision bumped on save, forget and pairing changes to reject pre-save stale settings reads.
    @ObservationIgnored private var revision: UInt64 = 0
    /// True after a successful save until a fresh post-save settings read lands for this pairing.
    private var awaitingServerOn = false

    @preconcurrency public init(
        passwords: MacPassword, device: Device, defaults: UserDefaults = .standard,
        unlockedFor: Duration = .seconds(2), busyFor: Duration = .seconds(10)
    ) {
        (self.passwords, self.device, self.defaults) = (passwords, device, defaults)
        (self.unlockedFor, self.busyFor) = (unlockedFor, busyFor)
    }

    /// His returns to the app: what he set up in Settings meanwhile redraws each page that asks `hasBiometry`.
    private var returns = 0
    public var hasBiometry: Bool {
        _ = returns
        return device.hasBiometry?() ?? PhoneBiometry.current.available
    }
    public func cameBack() { returns += 1 }
    public var isBusy: Bool { phase != .idle && phase != .unlocked }

    /// This iPhone keeps the paired computer's password. Known without asking the computer.
    public var hasPassword: Bool {
        // "Run once" can have forgotten it.
        memory.hasPassword && link.map { !passwords.isMissing(for: $0) } == true
    }

    public func beginRead() -> ReadToken { ReadToken(revision: revision, link: link) }

    public func state(_ view: SettingsView?) -> UnlockState {
        displayState(view, hasBiometry: hasBiometry, isMissing: link != nil && !hasPassword)
    }

    /// Metadata for labels only. Ignore a read overtaken by a save or a different pairing.
    public private(set) var displayedPassword: Bool?
    @ObservationIgnored private var presenceRead = 0

    public func refreshPasswordPresence() async {
        guard let link else { displayedPassword = false; return }
        presenceRead += 1
        let read = presenceRead
        let token = beginRead()
        let kept = await passwords.readPresence(for: link)
        guard token == beginRead(), read == presenceRead else { return }
        if displayedPassword != kept { displayedPassword = kept }
    }

    /// The injected device supplies both display and action checks in synthetic runs.
    public func displayState(_ view: SettingsView?, biometry: PhoneBiometry) -> UnlockState {
        displayState(
            view, hasBiometry: device.hasBiometry?() ?? biometry.available, isMissing: displayedPassword == false)
    }

    /// Rendering uses the last metadata read. A tap still calls state(_:) with fresh device checks.
    private func displayState(_ view: SettingsView?, hasBiometry: Bool, isMissing: Bool) -> UnlockState {
        var held = memory
        if held.hasPassword, isMissing { held.forgot(held.again) }
        return UnlockState.of(
            view, memory: held, hasBiometry: hasBiometry,
            isSwitchConfirmed: awaitingServerOn && held.hasPassword)
    }

    /// The pairing as loaded, and each change of it, never before: a sweep before it is known would delete a good
    /// password. Another computer's and an unpaired one's go.
    public func paired(_ link: String?) {
        if link == nil { defaults.set(true, forKey: Self.cleanupKey) }
        if defaults.bool(forKey: Self.cleanupKey) { retryPasswordCleanup() } else { passwords.sweep(keeping: link) }
        // Another computer's, or an unpaired one's, goes with its password.
        defaults.set(kept.filter { $0.key == link }, forKey: Self.memoryKey)
        if self.link != link || link == nil {
            displayedPassword = nil
            revision += 1
            awaitingServerOn = false
            (phase, trouble, gate) = (.idle, nil, nil)
        }
        self.link = link
        memory = Self.memory(link.flatMap { kept[$0] })
    }

    private static let cleanupKey = "unlock.pendingPasswordCleanup"

    public func retryPasswordCleanup() {
        guard defaults.bool(forKey: Self.cleanupKey), passwords.sweep(keeping: nil) else { return }
        defaults.removeObject(forKey: Self.cleanupKey)
    }

    /// Nothing stored, or a record this build can't read, starts afresh.
    private static func memory(_ stored: Data?) -> UnlockMemory {
        guard let stored else { return UnlockMemory() }
        do { return try JSONDecoder().decode(UnlockMemory.self, from: stored) } catch { return UnlockMemory() }
    }

    /// The computer refused the password "Run once" sent: it is gone, and Unlock asks for it again.
    public func adminRefused() {
        awaitingServerOn = false
        if memory.hasPassword { keep { $0.forgot(.wrong) } }
    }

    private var kept: [String: Data] {
        defaults.dictionary(forKey: Self.memoryKey) as? [String: Data] ?? [:]
    }

    private func keep(_ change: (inout UnlockMemory) -> Void) {
        guard let link else { return }
        let had = memory.hasPassword
        change(&memory)
        // Only what Unlock itself forgets: a password "Run once" alone keeps stays.
        if had && !memory.hasPassword { passwords.forget(link) }
        persistMemory(for: link)
    }

    private func persistMemory(for link: String) {
        var all = kept
        // A record that can't be written leaves none, never an outdated one.
        do { all[link] = try JSONEncoder().encode(memory) } catch { all[link] = nil }
        defaults.set(all, forKey: Self.memoryKey)
    }

    /// What a read of the computer says: a fresh off switch forgets the password, an open computer ends the red card.
    /// Reads started before a save (`token`) never undo that save when they land late.
    public func read(_ view: SettingsView?, from token: ReadToken? = nil) {
        guard let view, let host = view.hostUnlock else { return }
        if let token, token != beginRead() { return }
        if let setting = view.setting(UnlockState.settingKey), !setting.isUnavailable {
            awaitingServerOn = false
            if !setting.value.isOn && memory.hasPassword {
                keep { $0.forgot(nil) }
            } else if setting.value.isOn && !memory.hasPassword && memory.again == nil,
                let link, passwords.isKept(for: link)
            {
                // A same-phone reinstall wipes UserDefaults while the Face ID-guarded Keychain item survives.
                keep { $0.saved() }
            }
        }
        // Only a read that says open: one that couldn't tell leaves the red card.
        guard host.isLocked == false else { return }
        if memory.isLeftTyped { keep { $0.isLeftTyped = false } }
        if trouble == .leftTyped { trouble = nil }
    }

    /// Biometrics, then the computer's switch, then the item: a fresh read that says off forgets a kept password, so
    /// nothing is kept until the switch is on. `turnOn` answers why it wouldn't.
    public func save(_ password: String, turnOn: () async -> String?) async -> Saved {
        guard let link else { return .cancelled }
        let requested = beginRead()
        switch await device.look("Keep your computer’s password") {
        case .passed: break
        case .cancelled: return .cancelled
        case .locked: return .biometryLocked
        }
        guard requested == beginRead() else { return .cancelled }
        if let why = await turnOn() { return .refused(why) }
        guard requested == beginRead() else { return .cancelled }
        guard passwords.keep(password, for: link) else {
            await refreshPasswordPresence()
            return .notKept
        }
        displayedPassword = true
        // Invalidate every read begun before the save completed, including ones started during turnOn.
        revision += 1
        keep { $0.saved() }
        awaitingServerOn = true
        trouble = nil
        return .kept
    }

    /// A Vault confirmation belongs to the computer shown when it opened.
    @discardableResult public func forget(for expected: String? = nil) -> Bool {
        guard let link, expected == nil || link == expected, passwords.forget(link) else { return false }
        revision += 1
        awaitingServerOn = false
        displayedPassword = false
        memory.forgot(nil)
        persistMemory(for: link)
        trouble = nil
        return true
    }

    /// What only the key finds before any try.
    public func show(_ found: UnlockTrouble) { trouble = found }

    public func dismiss() {
        trouble = nil
        if phase == .unlocked { phase = .idle }
    }

    /// One try. A card's Unlock answers only on `.unlocked`.
    public func run(api: any UnlockLifeAPI, isOutOfReach: Bool, state: UnlockState) async -> HostUnlockOutcome {
        if isBusy { return .failed("Still unlocking…") }
        if isOutOfReach { return end(.outOfReach) }
        guard case .ready = state, let link else {
            return .failed(state.whyNot, missing: state == .noBiometry ? .biometrics : nil)
        }
        (phase, trouble, gate) = (.looking, nil, nil)
        settling?.cancel()
        var slow: Task<Void, Never>?
        defer { slow?.cancel() }
        let ended = await UnlockTry.run(
            api: api,
            password: {
                self.phase = .confirming
                return await self.passwords.kept(for: link, reason: "Unlock your computer")
            },
            sending: {
                self.phase = .sending(isSlow: false)
                slow = Task {
                    do { try await Task.sleep(for: Self.slow) } catch { return }
                    if case .sending = self.phase { self.phase = .sending(isSlow: true) }
                }
            })
        // Another computer was paired meanwhile: nothing of this try applies.
        guard self.link == link else { return .cancelled }
        switch ended {
        case .answered(let answer): return end(.of(finish: answer))
        case .refused(let why): return end(.of(refusal: why))
        case .outOfReach: return end(.outOfReach)
        case .cancelled:
            phase = .idle
            return .cancelled
        case .faceChanged:
            awaitingServerOn = false
            keep { $0.forgot(.faceChanged) }
            (phase, trouble) = (.idle, .faceChanged)
            return .failed(UnlockTrouble.faceChanged.title)
        }
    }

    private func settle(after pause: Duration) {
        let ending = phase
        settling = Task {
            do { try await Task.sleep(for: pause) } catch { return }
            if phase == ending { phase = .idle }
        }
    }

    private func end(_ result: UnlockResult) -> HostUnlockOutcome {
        if result.forgets { awaitingServerOn = false }
        keep { $0.took(result) }
        phase = .idle
        switch result.shows {
        case .unlocked:
            phase = .unlocked
            settle(after: unlockedFor)
            device.feel(true)
            return .unlocked
        case .stillUnlocking:
            phase = .sending(isSlow: true)
            settle(after: busyFor)
            return .failed("Still unlocking…")
        case .trouble(let found):
            trouble = found
            device.feel(found == .alreadyOpen)
            return found == .alreadyOpen ? .alreadyOpen : .failed(found.title)
        case .allowTyping:
            gate = result.shows
            return .failed("Let Life type on your computer, then tap Unlock again.")
        case .off: return .failed("Unlock is off on your computer. Tap Unlock to turn it on.")
        }
    }
}
