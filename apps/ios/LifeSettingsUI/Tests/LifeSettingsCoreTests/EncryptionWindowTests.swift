import LifeSettingsCore
import Testing

@Test internal func encryptionWindowRetriesUntilDirect() {
    for state in ["off", "on"] {
        #expect(EncryptionWindow.checking.shouldRefresh(mac: true, busy: false, state: state))
        #expect(EncryptionWindow.remote.shouldRefresh(mac: true, busy: false, state: state))
        #expect(!EncryptionWindow.local.shouldRefresh(mac: true, busy: false, state: state))
        #expect(!EncryptionWindow.remote.shouldRefresh(mac: false, busy: false, state: state))
    }
    #expect(EncryptionWindow.local.shouldRefresh(mac: true, busy: false, state: "waiting"))
    #expect(EncryptionWindow.local.shouldRefresh(mac: true, busy: false, state: "encrypting"))
}
