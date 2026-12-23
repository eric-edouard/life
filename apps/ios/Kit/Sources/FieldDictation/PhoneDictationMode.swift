import Foundation
import LifeWire

/// How this phone transcribes dictation (`phone.dictation` in `read_settings`):
/// built-in Apple on-device speech by default (no streaming), Mac Parakeet Ultra (streaming), or Remote Microsoft MAI
/// via OpenRouter (chunked streaming).
///
/// Both `.pairedHost` and `.remote` opt-ins are bound to the exact active `(lifeOrigin, lifeClientID, voiceServerID)`
/// pairing. Re-pairing with another computer (including an older host that omits `phone.dictation`), unpairing, or
/// swapping either half alone resolves back to `.appleOnDevice` until that pairing explicitly consents again.
///
/// The raw values are the phone's own, kept with its unsent recordings: Life's names are `PhoneSettingValues.Dictation`.
public enum PhoneDictationMode: String, Sendable, CaseIterable {
    case appleOnDevice = "apple"
    case pairedHost = "host"
    case remote = "remote"

    /// Structured identity of the active pairing pair (Life connector + Voice server).
    public struct Pairing: Equatable, Sendable {
        /// Life connector identity (`origin` + `clientID`).
        public let lifeID: String
        /// Pinned Voice server identity (`serverID`).
        public let voiceServerID: String

        public var scope: String { "\(lifeID)\(PhoneDictationMode.separator)\(voiceServerID)" }

        /// Builds a pairing identity when both the Life connector and Voice server are paired.
        public init?(lifeOrigin: String?, lifeClientID: String?, voiceServerID: String?) {
            guard
                let resolvedLifeID: String = PhoneDictationMode.lifeIdentity(
                    origin: lifeOrigin, clientID: lifeClientID),
                let voiceServerID, !voiceServerID.isEmpty
            else { return nil }
            self.lifeID = resolvedLifeID
            self.voiceServerID = voiceServerID
        }
    }

    /// Result of applying a `read_settings` payload to dictation mode and unrelated phone settings.
    public struct ReadOutcome: Equatable, Sendable {
        /// Next coordinator action for unrelated phone settings (`appearance`, `noPendant`, etc.).
        public let action: PhoneSettingsCoordinator.Action
        /// True when Life still says `host` or `remote` after a partial pairing change and should be cleared on Life.
        public let shouldResetHostOnLife: Bool
    }

    /// Where the phone keeps the pairing-scoped choice (`@AppStorage`), followed by `PhoneSettings`.
    public static let key: String = "dictation.mode"
    /// Life's `read_settings` / `change_setting` key for phone dictation mode.
    public static let settingKey: String = "phone.dictation"

    private static let awaitingConsentPrefix: String = "awaitingConsent"
    private static let awaitingRemoteConsentPrefix: String = "awaitingRemoteConsent"
    private static let separator: String = "\u{1F}"

    /// Resolves the stored value for `pairing`: only a `.pairedHost` or `.remote` opt-in recorded for this exact
    /// pairing activates host/remote upload; missing, legacy unscoped, awaiting-consent, unpaired, or different-pairing
    /// values default to `.appleOnDevice`.
    public static func resolve(stored: String?, pairing: Pairing?) -> Self {
        guard let stored, let pairing else { return .appleOnDevice }
        if stored == Self.encoded(.remote, for: pairing) { return .remote }
        if stored == Self.encoded(.pairedHost, for: pairing) { return .pairedHost }
        if let pending = Self.parseAwaitingRemoteConsent(stored), pending.lifeID == pairing.lifeID,
            pending.voiceServerID == nil || pending.voiceServerID == pairing.voiceServerID
        {
            return .pairedHost
        }
        return .appleOnDevice
    }

    /// Reads the effective mode for `pairing` from `defaults`.
    public static func kept(for pairing: Pairing?, in defaults: UserDefaults = .standard) -> Self {
        Self.resolve(stored: defaults.string(forKey: Self.key), pairing: pairing)
    }

    /// Revokes cached Host/Remote consent immediately when the owner narrows in Settings (any choice but the two, or a reset, revokes both;
    /// switching `remote` → `host` revokes Remote immediately so stale in-flight `read_settings` returning `remote`
    /// cannot restore Remote).
    public static func applyOwnerSelection(
        settingKey: String, value: SettingValue,
        lifeOrigin: String?, lifeClientID: String?,
        in defaults: UserDefaults = .standard
    ) {
        guard settingKey == Self.settingKey else { return }
        // Whatever the computer calls it: a choice that is neither sends no recording.
        if value != .string(Self.pairedHost.rawValue), value != .string(Self.remote.rawValue) {
            if let lifeID: String = Self.lifeIdentity(origin: lifeOrigin, clientID: lifeClientID) {
                Self.write(Self.encodedAwaitingConsent(forLifeID: lifeID, voiceServerID: nil), in: defaults)
            } else if let current: String = defaults.string(forKey: Self.key), Self.parseScoped(current) != nil {
                Self.write(nil, in: defaults)
            }
            return
        }
        if value == .string(Self.pairedHost.rawValue) {
            if let lifeID: String = Self.lifeIdentity(origin: lifeOrigin, clientID: lifeClientID) {
                let voiceID = defaults.string(forKey: Self.key).flatMap(Self.parseScoped)?.voiceServerID
                Self.write(
                    Self.encodedAwaitingRemoteConsent(forLifeID: lifeID, voiceServerID: voiceID), in: defaults)
            }
        }
    }

    /// Applies `phone.dictation` immediately on every `read_settings` (never deferred behind unrelated `noPendant` or
    /// first-move uploads), then advances `coordinator` for the rest of the phone's settings.
    public static func applyRead(
        phone: PhoneSettingValues,
        for pairing: Pairing?,
        coordinator: inout PhoneSettingsCoordinator,
        in defaults: UserDefaults = .standard
    ) -> ReadOutcome {
        let choice: Self? = phone.dictation.flatMap { Self(rawValue: $0.rawValue) }
        let shouldReset: Bool = Self.applyChoice(choice, for: pairing, in: defaults)
        let action: PhoneSettingsCoordinator.Action = coordinator.onRead(phone: phone)
        return ReadOutcome(action: action, shouldResetHostOnLife: shouldReset)
    }

    /// Records that the paired Voice server changed or was cleared: any existing Host/Remote opt-in for that Life
    /// pairing is revoked and held in `awaitingConsent` so passive `read_settings` refreshes never transfer consent to
    /// a different Voice server.
    public static func noteVoiceServerChanged(in defaults: UserDefaults = .standard) {
        guard let stored: String = defaults.string(forKey: Self.key),
            let lifeID: String = Self.parseScoped(stored)?.lifeID
                ?? Self.parseAwaitingRemoteConsent(stored)?.lifeID
        else { return }
        Self.write(Self.encodedAwaitingConsent(forLifeID: lifeID, voiceServerID: nil), in: defaults)
    }

    /// Records that a Life pairing completed while a previous Voice server is still paired: requires fresh consent.
    public static func noteLifePaired(
        origin: String?, clientID: String?, retainedVoiceServerID: String?, in defaults: UserDefaults = .standard
    ) {
        guard let lifeID: String = Self.lifeIdentity(origin: origin, clientID: clientID),
            let retainedVoiceServerID, !retainedVoiceServerID.isEmpty
        else { return }
        Self.write(
            Self.encodedAwaitingConsent(forLifeID: lifeID, voiceServerID: retainedVoiceServerID), in: defaults)
    }

    /// Requires fresh Host/Remote consent for the active Life pairing after a Voice-only pairing change.
    public static func requireFreshConsent(
        forLifeOrigin lifeOrigin: String?, lifeClientID: String?, in defaults: UserDefaults = .standard
    ) {
        guard let lifeID: String = Self.lifeIdentity(origin: lifeOrigin, clientID: lifeClientID) else { return }
        Self.write(Self.encodedAwaitingConsent(forLifeID: lifeID, voiceServerID: nil), in: defaults)
    }

    /// Applies `choice` from `read_settings` for `pairing` to `defaults`.
    /// Returns true when Life still holds `host`/`remote` while a partial pairing change requires fresh consent,
    /// signaling the caller to clear `phone.dictation` on Life.
    internal static func applyChoice(_ choice: Self?, for pairing: Pairing?, in defaults: UserDefaults) -> Bool {
        let current: String? = defaults.string(forKey: Self.key)
        guard let choice, choice == .pairedHost || choice == .remote else {
            Self.write(nil, in: defaults)
            return false
        }
        guard let pairing else {
            if let current, let scoped = Self.parseScoped(current) {
                Self.write(Self.encodedAwaitingConsent(forLifeID: scoped.lifeID, voiceServerID: nil), in: defaults)
            }
            return false
        }
        if let current {
            if Self.isBlockedByAwaitingConsent(current, pairing: pairing) {
                return true
            }
            if choice == .remote, Self.isBlockedByAwaitingRemoteConsent(current, pairing: pairing) {
                return false
            }
            if let scoped = Self.parseScoped(current) {
                if scoped.lifeID == pairing.lifeID, scoped.voiceServerID != pairing.voiceServerID {
                    Self.write(Self.encodedAwaitingConsent(forLifeID: pairing.lifeID, voiceServerID: nil), in: defaults)
                    return true
                }
                if scoped.voiceServerID == pairing.voiceServerID, scoped.lifeID != pairing.lifeID {
                    Self.write(
                        Self.encodedAwaitingConsent(forLifeID: pairing.lifeID, voiceServerID: pairing.voiceServerID),
                        in: defaults)
                    return true
                }
            }
        }
        Self.write(Self.encoded(choice, for: pairing), in: defaults)
        return false
    }

    private static func isBlockedByAwaitingConsent(_ stored: String, pairing: Pairing) -> Bool {
        guard let consent: (lifeID: String, voiceServerID: String?) = Self.parseAwaitingConsent(stored),
            consent.lifeID == pairing.lifeID
        else { return false }
        return consent.voiceServerID == nil || consent.voiceServerID == pairing.voiceServerID
    }

    private static func isBlockedByAwaitingRemoteConsent(_ stored: String, pairing: Pairing) -> Bool {
        guard let consent = Self.parseAwaitingRemoteConsent(stored), consent.lifeID == pairing.lifeID else {
            return false
        }
        return consent.voiceServerID == nil || consent.voiceServerID == pairing.voiceServerID
    }

    private static func lifeIdentity(origin: String?, clientID: String?) -> String? {
        guard let origin, !origin.isEmpty else { return nil }
        return "\(origin)\(Self.separator)\(clientID ?? "")"
    }

    private static func encoded(_ mode: Self, for pairing: Pairing) -> String {
        "\(mode.rawValue)\(Self.separator)\(pairing.scope)"
    }

    private static func encodedAwaitingConsent(forLifeID lifeID: String, voiceServerID: String?) -> String {
        "\(Self.awaitingConsentPrefix)\(Self.separator)\(lifeID)\(Self.separator)\(voiceServerID ?? "")"
    }

    private static func encodedAwaitingRemoteConsent(forLifeID lifeID: String, voiceServerID: String?) -> String {
        "\(Self.awaitingRemoteConsentPrefix)\(Self.separator)\(lifeID)\(Self.separator)\(voiceServerID ?? "")"
    }

    private static func parseScoped(_ stored: String) -> (mode: Self, lifeID: String, voiceServerID: String)? {
        let parts: [Substring] = stored.split(separator: Character(Self.separator), omittingEmptySubsequences: false)
        var iter: IndexingIterator<[Substring]> = parts.makeIterator()
        guard let tag: Substring = iter.next(),
            let origin: Substring = iter.next(),
            let clientID: Substring = iter.next(),
            let voiceServerID: Substring = iter.next(),
            iter.next() == nil,
            let mode = Self(rawValue: String(tag)),
            mode == .pairedHost || mode == .remote,
            !origin.isEmpty,
            !voiceServerID.isEmpty
        else { return nil }
        return (mode, "\(origin)\(Self.separator)\(clientID)", String(voiceServerID))
    }

    private static func parseAwaitingConsent(_ stored: String) -> (lifeID: String, voiceServerID: String?)? {
        Self.parseAwaiting(stored, prefix: Self.awaitingConsentPrefix)
    }

    private static func parseAwaitingRemoteConsent(_ stored: String) -> (lifeID: String, voiceServerID: String?)? {
        Self.parseAwaiting(stored, prefix: Self.awaitingRemoteConsentPrefix)
    }

    private static func parseAwaiting(_ stored: String, prefix: String) -> (lifeID: String, voiceServerID: String?)? {
        let parts: [Substring] = stored.split(separator: Character(Self.separator), omittingEmptySubsequences: false)
        var iter: IndexingIterator<[Substring]> = parts.makeIterator()
        guard let tag: Substring = iter.next(),
            let origin: Substring = iter.next(),
            let clientID: Substring = iter.next(),
            let voiceServerID: Substring = iter.next(),
            iter.next() == nil,
            tag == Substring(prefix),
            !origin.isEmpty
        else { return nil }
        return ("\(origin)\(Self.separator)\(clientID)", voiceServerID.isEmpty ? nil : String(voiceServerID))
    }

    private static func write(_ value: String?, in defaults: UserDefaults) {
        if let value {
            if defaults.string(forKey: Self.key) != value {
                defaults.set(value, forKey: Self.key)
            }
        } else if defaults.object(forKey: Self.key) != nil {
            defaults.removeObject(forKey: Self.key)
        }
    }
}
