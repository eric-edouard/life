import Foundation
import Wire

/// `change_setting`'s arguments: his tap, `confirmed` after "Are you sure?", `acceptsRetention` when accepting a model
/// that may keep a copy.
public struct SettingChangeRequest: Encodable, Sendable {
    /// Choosing instant feedback changes only phone detection, independent of sample retention.
    public static let enableHeyLife = SettingChangeRequest(key: "voice.heyLife", value: .bool(true), confirmed: false)

    public struct Change: Encodable, Sendable, Equatable {
        public let key: String
        public let value: SettingValue

        public init(key: String, value: SettingValue) { (self.key, self.value) = (key, value) }
    }

    public let changes: [Change]
    public let confirmed: Bool?
    public let initialReporting: Bool?
    public let acceptsRetention: String?

    public init(key: String, value: SettingValue, confirmed: Bool, acceptsRetention: String? = nil) {
        self.init(changes: [Change(key: key, value: value)], confirmed: confirmed, acceptsRetention: acceptsRetention)
    }

    public init(
        changes: [Change], confirmed: Bool = false, acceptsRetention: String? = nil, initialReporting: Bool = false
    ) {
        self.initialReporting = initialReporting ? true : nil
        self.changes = changes
        self.confirmed = confirmed ? true : nil
        self.acceptsRetention = acceptsRetention
    }
}

/// The settings the phone itself carries out (`phone.*`); nil when Life holds no value.
public struct PhoneSettingValues: Equatable, Sendable {
    public enum Appearance: String, Sendable { case auto, dark, light }

    public let appearance: Appearance?
    public let messagingRows: MessagingRows?
    public let pendantLight: Int?
    public let pendantBatteryWarning: Int?
    public let pendantStorageWarning: Int?
    public let hasNoPendant: Bool?
    /// Read from Life only (`phone.pendantLightOff`), never written up from the phone: it turns the light off over
    /// `pendantLight`.
    public let isPendantLightOff: Bool?
    /// Read from Life only (`phone.haptics`), kept by `PhoneHaptics`.
    public let isHapticsOn: Bool?

    public init(
        appearance: Appearance? = nil, messagingRows: MessagingRows? = nil,
        pendantLight: Int? = nil, pendantBatteryWarning: Int? = nil, pendantStorageWarning: Int? = nil,
        hasNoPendant: Bool? = nil, isPendantLightOff: Bool? = nil, isHapticsOn: Bool? = nil
    ) {
        (self.appearance, self.messagingRows) = (appearance, messagingRows)
        (self.pendantLight, self.hasNoPendant) = (pendantLight, hasNoPendant)
        (self.isPendantLightOff, self.isHapticsOn) = (isPendantLightOff, isHapticsOn)
        (self.pendantBatteryWarning, self.pendantStorageWarning) = (pendantBatteryWarning, pendantStorageWarning)
    }

    enum Key {
        static let appearance = "phone.appearance"
        static let messagingRows = "phone.messagingRows"
        static let pendantLight = "phone.pendantLight"
        static let pendantBatteryWarning = "phone.pendantBatteryWarning"
        static let pendantStorageWarning = "phone.pendantStorageWarning"
        static let noPendant = "phone.noPendant"
        static let androidSyncOn = "phone.androidSyncOn"
        static let siri = "phone.siri"
        static let notificationSounds = "phone.notificationSounds"
        static let composerScreenCapture = "phone.composerScreenCapture"
        static let pendantLightOff = "phone.pendantLightOff"
        static let haptics = "phone.haptics"
    }

    public static let keys = PhoneSettingValues().byKey.map(\.key)

    public func only(_ keys: Set<String>) -> PhoneSettingValues {
        func kept<T>(_ value: T?, _ key: String) -> T? { keys.contains(key) ? value : nil }
        return PhoneSettingValues(
            appearance: kept(appearance, Key.appearance),
            messagingRows: kept(messagingRows, Key.messagingRows), pendantLight: kept(pendantLight, Key.pendantLight),
            pendantBatteryWarning: kept(pendantBatteryWarning, Key.pendantBatteryWarning),
            pendantStorageWarning: kept(pendantStorageWarning, Key.pendantStorageWarning),
            hasNoPendant: kept(hasNoPendant, Key.noPendant))
    }

    fileprivate var byKey: [(key: String, value: SettingValue?)] {
        [
            (Key.appearance, appearance.map { .string($0.rawValue) }),
            (Key.messagingRows, messagingRows.map { .string($0.rawValue) }),
            (Key.pendantLight, pendantLight.map { .number(Double($0)) }),
            (Key.pendantBatteryWarning, pendantBatteryWarning.map { .number(Double($0)) }),
            (Key.pendantStorageWarning, pendantStorageWarning.map { .number(Double($0)) }),
            (Key.noPendant, hasNoPendant.map(SettingValue.bool)),
        ]
    }
}

extension SettingsView {
    public var phone: PhoneSettingValues {
        typealias Key = PhoneSettingValues.Key
        func value(_ key: String) -> SettingValue? { setting(key).map(\.value).flatMap { $0 == .null ? nil : $0 } }
        return PhoneSettingValues(
            appearance: value(Key.appearance)?.text.flatMap(PhoneSettingValues.Appearance.init),
            messagingRows: value(Key.messagingRows)?.text.flatMap(MessagingRows.init),
            pendantLight: value(Key.pendantLight)?.number,
            pendantBatteryWarning: value(Key.pendantBatteryWarning)?.number,
            pendantStorageWarning: value(Key.pendantStorageWarning)?.number,
            hasNoPendant: value(Key.noPendant)?.isOn, isPendantLightOff: value(Key.pendantLightOff)?.isOn,
            isHapticsOn: value(Key.haptics)?.isOn)
    }

    /// Whether Siri may ask Life and tell it things (`phone.siri`, off by default), as Life holds it now; a Life without it counts as off.
    public var isSiriOn: Bool { setting(PhoneSettingValues.Key.siri)?.value.isOn == true }

    /// Whether Ask Life's + menu offers Current screen (`phone.composerScreenCapture`, Developer tools, off by default).
    public var isComposerScreenCaptureOn: Bool {
        setting(PhoneSettingValues.Key.composerScreenCapture)?.value.isOn == true
    }

    /// The phone's own values Life doesn't hold, to write up (`onlyUnset`: only where Life still has its default).
    public func phoneChanges(to local: PhoneSettingValues, onlyUnset: Bool) -> [SettingChangeRequest.Change] {
        local.byKey.compactMap { key, value in
            guard let value, let setting = setting(key), setting.value != value, !(onlyUnset && setting.isChanged),
                setting.choices?.contains(where: { $0.value == value }) ?? true
            else { return nil }
            return SettingChangeRequest.Change(key: key, value: value)
        }
    }
}
