import LifeOnboarding
import LifeWire
import Testing

@Suite("PhonePermission")
struct PhonePermissionTests {
    @Test func whatIsMissingComesFirst() {
        let all = PhonePermissions([
            .init(.notifications, .allowed), .init(.microphone, .notAsked), .init(.location, .off),
            .init(.bluetooth, .skipped), .init(.camera, .notAsked),
        ])
        #expect(all.lines.map(\.permission) == [.location, .notifications, .microphone, .camera])
        #expect(all.missing == 1 && all.needsSettings && all.summary == "1 missing")
        #expect(all.lead(device: "your iPhone") == "What your iPhone lets Life do, and what is missing.")
    }

    /// Camera is asked at first use; unasked microphone is askable in Settings without being flagged as missing.
    @Test func onlyWhatSetupAsksIsMissingBeforeItIsAsked() {
        let camera = PhonePermissions.Line(.camera, .notAsked)
        #expect(!camera.isMissing && !camera.canAsk && camera.words == "Camera, asked when you first use it")
        let voice = PhonePermissions.Line(.microphone, .notAsked)
        #expect(!voice.isMissing && voice.canAsk && voice.words == "Microphone, not allowed yet")
        #expect(!PhonePermission.microphone.isAskedAtSetup)
        #expect(PhonePermissions.Line(.microphone, .off).isMissing)
        #expect(PhonePermissions.Line(.camera, .off).isMissing)
    }

    /// iOS never says he refused Health, so Life never says he allowed it.
    @Test func healthIsNeverCalledAllowed() {
        let health = PhonePermissions.Line(.health, .asked)
        #expect(!health.isMissing && health.words.hasPrefix("Health, asked"))
        #expect(PhonePermissions([health]).lead(device: "this Mac") == "Nothing is missing, as far as this Mac tells.")
    }

    /// Nothing asks for Focus later, so its row asks; leaving it is no fault.
    @Test func focusIsAskedInPlace() {
        let focus = PhonePermissions.Line(.focus, .notAsked)
        #expect(focus.canAsk && !focus.isMissing && focus.words == "Focus, not allowed yet")
        #expect(PhonePermissions([focus]).summary == "Nothing missing")
    }

    @Test func nothingReadIsUnknown() {
        let none = PhonePermissions([])
        #expect(none.lead(device: "this Mac") == "Unknown right now." && none.summary == nil && !none.needsSettings)
    }

    /// Each opens its own pane on the Mac; what has none there opens Privacy & Security.
    @Test func aMacPermissionOpensItsOwnPane() {
        let app = "com.example.life.desktop"
        let privacy = "x-apple.systempreferences:com.apple.preference.security?Privacy"
        let notifications = "x-apple.systempreferences:com.apple.Notifications-Settings.extension"
        #expect(MacSettingsPane(.microphone).url(app: app) == "\(privacy)_Microphone")
        #expect(MacSettingsPane.photos.url(app: app) == "\(privacy)_Photos")
        #expect(MacSettingsPane(.notifications).url(app: app) == "\(notifications)?id=\(app)")
        #expect(MacSettingsPane(.notifications).url(app: nil) == notifications)
        #expect(MacSettingsPane(.camera).url(app: app) == privacy)
    }

    @Test func aLimitedOneNeedsSettings() {
        let all = PhonePermissions([.init(.location, .limited(.whileOpen))])
        #expect(all.needsSettings && all.missing == 1)
    }

    /// Regression case `live-activities-off-unseen`: iOS asks nothing first, so they are on, or off in its Settings alone.
    @Test func liveActivitiesTurnedOffSayWhereToTurnThemOn() {
        let off = PhonePermissions([.init(.notifications, .allowed), .init(.liveActivities, .off)])
        #expect(off.lines.first?.permission == .liveActivities && off.needsSettings)
        #expect(off.lines.first?.words == "Live Activities, not allowed" && off.lines.first?.canAsk == false)
        let on = PhonePermissions([.init(.notifications, .allowed), .init(.liveActivities, .allowed)])
        #expect(on.missing == 0 && !on.needsSettings)
    }

    @Test func alarmsAreAskedWhenFirstUsed() {
        let notAsked = PhonePermissions.Line(.alarms, .notAsked)
        #expect(!notAsked.isMissing && !notAsked.canAsk && notAsked.words == "Alarms, asked when you first use it")
        #expect(PhonePermissions.Line(.alarms, .off).isMissing)
        #expect(!PhonePermissions.Line(.alarms, .allowed).isMissing)
    }
}
