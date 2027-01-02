/// One page of the phone's setup, in the order of the day it draws (`docs/design/2026-12-23-phone-onboarding`).
public enum SetupPage: String, CaseIterable, Hashable, Sendable {
    case awake, backup, past, answers, health, notifications, google, place, pendant, voice
    case recordingPrivacy = "recording_privacy"
    case logins, unlock
    case chats, plate

    /// The pages the phone's own setup drives; computer moments stay read-only status at the end.
    public static let phonePages: [SetupPage] = [
        .health, .notifications, .place, .pendant, .voice, .recordingPrivacy, .logins, .unlock,
    ]

    /// Whether this page belongs to the phone's setup walk.
    public var isPhonePage: Bool { Self.phonePages.contains(self) }

    /// The moment of the day it switches on.
    public var time: String {
        switch self {
        case .awake: "01:30"
        case .backup: "03:10"
        case .past: "04:00"
        case .answers: "06:30"
        case .health: "07:15"
        case .notifications: "08:40"
        case .google: "09:45"
        case .place: "10:20"
        case .pendant: "11:00"
        case .voice: "11:30"
        case .recordingPrivacy: "11:45"
        case .logins: "12:10"
        case .unlock: "12:30"
        case .chats: "13:00"
        case .plate: "18:30"
        }
    }

    public var isAtNight: Bool { [.awake, .backup, .past].contains(self) }

    public var name: String {
        switch self {
        case .awake: "Night work"
        case .backup: "Backup"
        case .past: "Your past"
        case .answers: "Answers"
        case .health: "Sleep"
        case .notifications: "Notifications"
        case .google: "Mail and calendar"
        case .place: "Places"
        case .pendant: "Pendant"
        case .voice: "Your voice"
        case .recordingPrivacy: "Recording privacy"
        case .logins: "Saved logins"
        case .unlock: "Unlock"
        case .chats: "Chats"
        case .plate: "Off your plate"
        }
    }

    /// What this moment of the day gives, once on.
    public var whenOn: String {
        switch self {
        case .awake: "Life can work while your computer stays awake."
        case .backup: "A locked copy of your memory is kept."
        case .past: "Life reads your past, night by night."
        case .answers: "Life is ready to answer you."
        case .health: "Life looks at how you slept."
        case .notifications: "Life tells you when it’s time to go."
        case .google: "Mail turns into plans."
        case .place: "Every conversation gets its place."
        case .pendant: "Your pendant hears it, so you don’t take notes."
        case .voice: "Life knows your voice from the others."
        case .recordingPrivacy: "Your recording privacy choice is saved."
        case .logins: "Your logins are kept on this phone."
        case .unlock: "This phone unlocks your computer."
        case .chats: "Replies are drafted, waiting for your OK."
        case .plate: "One thing less to think about."
        }
    }

    /// What is missing while it is off.
    public var whenOff: String {
        switch self {
        case .awake: "Life pauses when your computer sleeps."
        case .backup: "There is no spare copy of your memory."
        case .past: "Life only knows you from today on."
        case .answers: "Life remembers, but can’t answer you."
        case .health: "Life doesn’t see how you slept."
        case .notifications: "Nothing reaches you until you open Life."
        case .google: "Life doesn’t see Gmail or Google Calendar."
        case .place: "Conversations have no place."
        case .pendant: "Life doesn’t hear your day."
        case .voice: "Life doesn’t know which voice is yours."
        case .recordingPrivacy: "Everything your pendant hears is kept."
        case .logins: "No logins saved on this phone yet."
        case .unlock: "This phone can’t unlock your computer yet."
        case .chats: "Life doesn’t see your messages."
        case .plate: "Tell Life what’s going on, whenever you like."
        }
    }
}
