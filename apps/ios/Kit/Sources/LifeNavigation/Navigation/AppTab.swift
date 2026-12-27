/// The app's three tabs: Life (the chat thread), Messaging (his chats) and Search (everything else). Not a page.
public enum AppTab: String, CaseIterable, Hashable, Sendable {
    case life, messaging, search
}
