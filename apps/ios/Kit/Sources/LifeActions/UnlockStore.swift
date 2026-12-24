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
        case idle, looking
        case sending(isSlow: Bool)
        case unlocked

        /// Over the round keys.
        public var isSending: Bool {
            if case .sending = self { true } else { false }
        }

        public var caption: String? {
            switch self {
            case .idle: nil
            case .looking: "Look at your iPhone"
            case .sending(isSlow: false): "Unlocking…"
            case .sending: "Still unlocking…"
            case .unlocked: "Unlocked"
            }
        }
    }

    /// What a Face ID check for saving came to.
    public enum Look: Equatable, Sendable { case passed, cancelled, locked }

    /// What keeping a password came to.
    public enum Saved: Equatable, Sendable {
        case kept, cancelled, faceLocked, notKept
        /// The computer's switch wouldn't go on, and why.
        case refused(String)
    }

    /// What only the app can ask of this iPhone: Face ID, the keys of the Unlock this replaced, and a tap back.
    public struct Device: Sendable {
        let hasFaceID: @MainActor @Sendable () -> Bool
        let look: @Sendable (String) async -> Look
        let deleteOldKeys: @MainActor @Sendable () -> Void
        /// True: it opened.
        let feel: @MainActor @Sendable (Bool) -> Void

        @preconcurrency public init(
            hasFaceID: @escaping @MainActor @Sendable () -> Bool, look: @escaping @Sendable (String) async -> Look,
            deleteOldKeys: @escaping @MainActor @Sendable () -> Void = { /* none here */  },
            feel: @escaping @MainActor @Sendable (Bool) -> Void = { _ in /* none here */ }
        ) {
            (self.hasFaceID, self.look, self.deleteOldKeys, self.feel) = (hasFaceID, look, deleteOldKeys, feel)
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
    private let defaults: UserDefaults
    /// The computer's password, one item shared with "Run once".
    private let passwords: MacPassword
    private let device: Device

    @preconcurrency public init(
        passwords: MacPassword, device: Device, defaults: UserDefaults = .standard,
        unlockedFor: Duration = .seconds(2), busyFor: Duration = .seconds(10)
    ) {
        (self.passwords, self.device, self.defaults) = (passwords, device, defaults)
        (self.unlockedFor, self.busyFor) = (unlockedFor, busyFor)
    }

    public var hasFaceID: Bool { device.hasFaceID() }
    public var isBusy: Bool { phase != .idle && phase != .unlocked }

    public func state(_ view: SettingsView?) -> UnlockState {
        var held = memory
        // "Run once" can have forgotten it.
        if held.hasPassword, let link, !passwords.isKept(for: link) { held.forgot(held.again) }
        return UnlockState.of(view, memory: held, hasFaceID: hasFaceID)
    }

    /// The pairing as loaded, and each change of it, never before: a sweep before it is known would delete a good
    /// password. Another computer's, an unpaired one's and the old signing keys all go.
    public func paired(_ link: String?) {
        passwords.sweep(keeping: link)
        // Another computer's, or an unpaired one's, goes with its password.
        defaults.set(kept.filter { $0.key == link }, forKey: Self.memoryKey)
        device.deleteOldKeys()
        if self.link != link { (phase, trouble, gate) = (.idle, nil, nil) }
        self.link = link
        memory = Self.memory(link.flatMap { kept[$0] })
    }

    /// Nothing stored, or a record this build can't read, starts afresh.
    private static func memory(_ stored: Data?) -> UnlockMemory {
        guard let stored else { return UnlockMemory() }
        do { return try JSONDecoder().decode(UnlockMemory.self, from: stored) } catch { return UnlockMemory() }
    }

    /// The computer refused the password "Run once" sent: it is gone, and Unlock asks for it again.
    public func adminRefused() {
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
        var all = kept
        // A record that can't be written leaves none, never an outdated one.
        do { all[link] = try JSONEncoder().encode(memory) } catch { all[link] = nil }
        defaults.set(all, forKey: Self.memoryKey)
    }

    /// What a read of the computer says: the switch off forgets the password, an open computer ends the red card.
    public func read(_ view: SettingsView?) {
        guard let view, let host = view.hostUnlock else { return }
        if let setting = view.setting(SettingsMap.unlockFromPhone), !setting.isUnavailable, !setting.value.isOn,
            memory.hasPassword
        {
            keep { $0.forgot(nil) }
        }
        // Only a read that says open: one that couldn't tell leaves the red card.
        guard host.isLocked == false else { return }
        if memory.isLeftTyped { keep { $0.isLeftTyped = false } }
        if trouble == .leftTyped { trouble = nil }
    }

    /// Face ID, then the computer's switch, then the item: a read that still says off forgets a kept password, so
    /// nothing is kept until the switch is on. `turnOn` answers why it wouldn't.
    public func save(_ password: String, turnOn: () async -> String?) async -> Saved {
        guard let link else { return .cancelled }
        switch await device.look("Keep your computer’s password") {
        case .passed: break
        case .cancelled: return .cancelled
        case .locked: return .faceLocked
        }
        if let why = await turnOn() { return .refused(why) }
        guard self.link == link, passwords.keep(password, for: link) else { return .notKept }
        keep { $0.saved() }
        trouble = nil
        return .kept
    }

    /// His "Turn off": the one password this iPhone keeps for this computer goes, whoever kept it.
    public func forget() {
        keep { $0.forgot(nil) }
        if let link { passwords.forget(link) }
        trouble = nil
    }

    /// What only the key finds before any try.
    public func show(_ found: UnlockTrouble) { trouble = found }

    public func dismiss() {
        trouble = nil
        if phase == .unlocked { phase = .idle }
    }

    /// One try. A card's Unlock answers only on `.unlocked`.
    public func run(api: any LifeAPI, isOutOfReach: Bool, state: UnlockState) async -> HostUnlockOutcome {
        guard case .ready = state, let link, !isBusy else { return .failed(state.summary) }
        if isOutOfReach { return end(.outOfReach) }
        (phase, trouble, gate) = (.looking, nil, nil)
        settling?.cancel()
        var slow: Task<Void, Never>?
        defer { slow?.cancel() }
        let ended = await UnlockTry.run(
            api: api,
            password: { await self.passwords.kept(for: link, reason: "Unlock your computer") },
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
            device.feel(false)
            return .failed(found.title)
        case .allowTyping, .removeOldUnlock:
            gate = result.shows
            return .failed(result.shows == .allowTyping ? "Let Life type there" : "Remove the old Unlock first")
        case .off: return .failed(UnlockState.off.summary)
        }
    }
}
