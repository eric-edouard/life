import LifeWire

/// The to-do apps Life can add to, by the names he knows them by.
public enum TodoApp {
    public static let key = "todoList"
    private static let names = ["reminders": "Apple Reminders", "google": "Google Tasks"]

    /// What to say while Life has no to-do app to add to: none picked, or one this computer can't use.
    public static func missing(_ value: SettingValue?, isWindows: Bool) -> (title: String, detail: String) {
        if case .record(let parts)? = value, let picked = parts["backend"]?.text {
            return ("Pick another to-do app", "Life can’t use \(names[picked] ?? picked) on this computer")
        }
        return ("Add a to-do app", isWindows ? "Google Tasks" : "Apple Reminders or Google Tasks")
    }
}
