import Foundation

/// What the phone says and opens while it reconnects one messaging network.
public enum NetworkReconnectWords {
    /// Opens the messenger on this phone, after copying a pairing code or PIN.
    public static func appURL(of network: String) -> URL? {
        switch network {
        case "whatsapp": URL(string: "whatsapp://")
        case "telegram": URL(string: "tg://")
        case "line": URL(string: "line://")
        default: nil
        }
    }

    /// How to use what `step` shows, worded for this phone where the bridge's own instructions assume a computer.
    public static func instructions(for step: BridgeSignInStep, of network: String) -> String? {
        switch (network, step.display?.type) {
        case ("whatsapp", .code):
            "Settings, Linked Devices, Link a Device, then “Link with phone number instead”."
        case ("line", .code): "Open LINE on your phone and enter this code there."
        case ("whatsapp", .qrCode):
            "Scan this code from WhatsApp on another device (Settings, Linked Devices, Link a Device)."
        case ("telegram", .qrCode):
            "Scan this code from Telegram on another device (Settings, Devices, Link Desktop Device)."
        default: step.instructions
        }
    }

    /// Label for switching between supported phone flows (`phone` <-> `qr`).
    public static func alternateFlowLabel(for flow: String) -> String {
        switch flow {
        case "qr": "Use QR code instead"
        case "phone": "Use phone number instead"
        default: "Try another way"
        }
    }
}
