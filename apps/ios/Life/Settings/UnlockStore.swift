import Foundation
import LifeNavigation
import LifeTransport
import LifeUI
import LifeWire
import MacLink
import Observation

/// Unlocking his computer from this iPhone: what it holds for the computer paired now, the try under way, and how the
/// last one went. The rules are Kit's (`UnlockResult`, `UnlockMemory`); the password itself is only `MacPassword`'s.
@Observable
final class UnlockStore {
    enum Phase: Equatable {
        case idle, looking
        case sending(isSlow: Bool)
        case unlocked

        /// Over the round keys.
        var caption: String? {
            switch self {
            case .idle: nil
            case .looking: "Look at your iPhone"
            case .sending(isSlow: false): "Unlocking…"
            case .sending: "Still unlocking…"
            case .unlocked: "Unlocked"
            }
        }
    }

    /// Past this a try reads as slow.
    private static let slow = Duration.seconds(3)
    private static let memoryPrefix = "unlock.memory."

    private(set) var phase = Phase.idle
    /// What went wrong, until he takes its one way on or leaves.
    private(set) var trouble: UnlockTrouble?
    /// Something only the computer can allow or take away, for the sheet to show.
    var gate: UnlockResult.Shows?
    private(set) var memory = UnlockMemory()
    private(set) var link: String?
    private let defaults = UserDefaults.standard
    /// The computer's password, one item shared with "Run once".
    private let passwords: MacPassword

    init(passwords: MacPassword) {
        self.passwords = passwords
    }

    var hasFaceID: Bool { UnlockKey.hasFaceID }
    var isBusy: Bool { phase != .idle && phase != .unlocked }

    func state(_ view: SettingsView?) -> UnlockState {
        var held = memory
        // "Run once" can have forgotten it.
        if held.hasPassword, let link, !passwords.isKept(for: link) { held.forgot(held.again) }
        return UnlockState.of(view, memory: held, hasFaceID: hasFaceID)
    }

    /// The pairing as loaded, and each change of it, never before: a sweep before it is known would delete a good
    /// password. Another computer's, an unpaired one's and the old signing keys all go.
    func paired(_ link: String?) {
        passwords.sweep(keeping: link)
        let kept = defaults.dictionaryRepresentation().keys.compactMap {
            $0.hasPrefix(Self.memoryPrefix) ? String($0.dropFirst(Self.memoryPrefix.count)) : nil
        }
        for stale in UnlockMemory.stale(kept, current: link) {
            defaults.removeObject(forKey: Self.memoryPrefix + stale)
        }
        UnlockKey.deleteOldKeys()
        if self.link != link { (phase, trouble, gate) = (.idle, nil, nil) }
        self.link = link
        memory =
            link.flatMap { defaults.data(forKey: Self.memoryPrefix + $0) }
            .flatMap { try? JSONDecoder().decode(UnlockMemory.self, from: $0) } ?? UnlockMemory()
    }

    /// The computer refused the password "Run once" sent: it is gone, and Unlock asks for it again.
    func adminRefused() {
        if memory.hasPassword { keep { $0.forgot(.wrong) } }
    }

    private func keep(_ change: (inout UnlockMemory) -> Void) {
        guard let link else { return }
        let had = memory.hasPassword
        change(&memory)
        // Only what Unlock itself forgets: a password "Run once" alone keeps stays.
        if had && !memory.hasPassword { passwords.forget(link) }
        defaults.set(try? JSONEncoder().encode(memory), forKey: Self.memoryPrefix + link)
    }

    /// What a read of the computer says: the switch off forgets the password, an open computer ends the red card.
    func read(_ view: SettingsView?) {
        guard let view, let host = view.hostUnlock else { return }
        if let setting = view.setting(SettingsMap.unlockFromPhone), !setting.isUnavailable, !setting.value.isOn,
            memory.hasPassword
        {
            keep { $0.forgot(nil) }
        }
        if !host.isLocked, memory.isLeftTyped { keep { $0.isLeftTyped = false } }
    }

    /// Face ID, then the item. False: he cancelled, or it couldn't be kept.
    func save(_ password: String) async -> Bool {
        guard let link, await UnlockKey.look("Keep your computer’s password") else { return false }
        guard self.link == link, passwords.keep(password, for: link) else { return false }
        keep { $0.saved() }
        trouble = nil
        return true
    }

    func forget() {
        keep { $0.forgot(nil) }
        trouble = nil
    }

    /// What only the key finds before any try.
    func show(_ found: UnlockTrouble) { trouble = found }

    func dismiss() {
        trouble = nil
        if phase == .unlocked { phase = .idle }
    }

    /// One try. A card's Unlock answers only on `.unlocked`.
    func run(api: any LifeAPI, isOutOfReach: Bool, state: UnlockState) async -> HostUnlockOutcome {
        guard case .ready = state, let link, !isBusy else { return .failed(state.summary) }
        if isOutOfReach { return end(.outOfReach) }
        (phase, trouble, gate) = (.looking, nil, nil)
        var slow: Task<Void, Never>?
        defer { slow?.cancel() }
        let ended = await UnlockTry.run(
            api: api,
            password: {
                switch await self.passwords.kept(for: link, reason: "Unlock your computer") {
                case .read(let password): .read(password)
                case .cancelled: .cancelled
                case .gone: .gone
                }
            },
            sending: {
                self.phase = .sending(isSlow: false)
                slow = Task {
                    try? await Task.sleep(for: Self.slow)
                    if !Task.isCancelled, case .sending = self.phase { self.phase = .sending(isSlow: true) }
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

    private func end(_ result: UnlockResult) -> HostUnlockOutcome {
        keep { $0.took(result) }
        phase = .idle
        switch result.shows {
        case .unlocked:
            phase = .unlocked
            Haptics.play(.success)
            return .unlocked
        case .stillUnlocking:
            phase = .sending(isSlow: true)
            return .failed("Still unlocking…")
        case .trouble(let found):
            trouble = found
            Haptics.play(.error)
            return .failed(found.title)
        case .allowTyping, .removeOldUnlock:
            gate = result.shows
            return .failed(result.shows == .allowTyping ? "Let Life type there" : "Remove the old Unlock first")
        case .off: return .failed(UnlockState.off.summary)
        }
    }
}
