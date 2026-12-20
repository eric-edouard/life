import Foundation

extension Setup {
    public var messagingAnswer: String { hasEnabledMessaging || whatsAppSaved ? "Continue" : "Skip for now" }
}
