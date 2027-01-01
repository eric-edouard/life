/// Whether a pendant remembered in the app's settings was paired by another iPhone. A backup or a transfer carries the
/// settings to a new iPhone but never the Keychain's this-device-only items, so the phone that paired it keeps one
/// stamp in both.
public enum PendantStamp {
    /// Only proof drops a pendant: a Keychain that can't be read keeps it.
    public static func isFromAnotherPhone(saved: String, here: Keychain.Lookup) -> Bool {
        switch here {
        case .found(let stamp): stamp != saved
        case .missing: true
        case .unreadable: false
        }
    }
}
