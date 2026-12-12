/// How `read_life_calendar_appointment` names one: by its push's id, or its own.
public enum AppointmentKey: Sendable, Hashable, Identifiable {
    case pushId(String)
    case appointment(String)

    public var id: String {
        switch self {
        case .pushId(let id): "push-\(id)"
        case .appointment(let id): id
        }
    }
}
