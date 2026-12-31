/// What a person calls each setting (`docs/design/2026-12-22-settings/wording.md`): its one name on the phone where
/// Life's own label is longer or vaguer, and the older names search still finds. A key missing here keeps Life's label,
/// so a new setting needs no app release.
enum SettingNames {
    /// A choice's name on the phone, where Life's own differs.
    static let choices: [String: [String: String]] = [
        "engine": ["Codex": "ChatGPT"],
        "backfillEngine": ["Codex": "ChatGPT", "Same as AI": "Same as Memory AI"],
        "portraitEngine": ["Same as AI": "Same as Memory AI"],
        "openrouter.speed": ["Balanced (fp8)": "Balanced"],
        "agentService.roleSelections": ["Use Agents run on": "Same as agents"],
    ]
    /// What leaving a setting empty means; "Not set" for any other.
    static let unset: [String: String] = [
        "phone.notificationWording": "Usual wording", "phone.notificationSounds": "Default",
        "agentService.instanceDefaults": "Each account’s own",
        "agentService.scopes": "None", "deviceNames": "None", "screen.excludedApps": "None",
        "agentService.claudeLogin": "Standard login",
    ]

    static let all: [String: (name: String, also: [String])] = [
        "phone.notificationSounds": ("Sounds", ["Notification sounds", "Ringtone", "Tone", "Alert sound"]),
        "phone.notificationWording": ("Notification wording", ["Notification previews"]),
        "reporting.diagnostics": (
            "Error reports",
            ["Help improve Life", "Life’s maker", "Share diagnostics", "Usage and diagnostics", "Send a report"]
        ),
        "reporting.analytics": ("Feature use", []),
        "reporting.setup": ("Setup progress", []),
        "preferences.minInterruptImpact": ("Interruptions", ["When may Life interrupt you?"]),
        "openAppAfterMinutes": ("Upload reminder", []),
        "nightlyReportAccount": ("Computer alerts", ["Nightly report", "Emails"]),
        "messaging.agentReplies": ("Draft replies", ["Drafts my replies"]),
        "messaging.readReceipts": ("Read receipts", ["Let people see I read and type", "Read receipts and typing"]),
        "messaging.typing": ("Typing", []),
        "phone.appearance": ("Appearance", ["How should Life look?"]),
        "phone.haptics": ("Haptics", ["Small taps you can feel"]),
        "autoAdd": ("New to-dos", ["To-dos I mention"]),
        "appointmentsCalendar": ("New appointments", ["Calendar"]),
        "payments.payWith": ("Payment apps", []),
        "phone.pendantLight": ("Light brightness", ["How bright should it glow?"]),
        "phone.noPendant": ("Use without a pendant", []),
        "vocabulary": ("Custom words", ["Words to spell right"]),
        "voice.pressInstruction": ("When I press the button", []),
        "voice.heyLife": ("Hey Life", ["Answer to “Hey Life”"]),
        "voice.heyLifeCheck": ("Whose voice counts", ["Hey Life voice check"]),
        "voice.heyLifeThreshold": ("Hey Life sensitivity", []),
        "voice.heyLifeTranscriber": ("“Hey Life” questions", []),
        "voice.speakers": ("Speaker names", ["Who is speaking"]),
        "voiceNaming": ("Suggested speaker names", []),
        "voiceGuessesShown": ("Show suggested names", []),
        "sources": ("Data sources", ["What does Life read?", "What Life knows", "Your data"]),
        "backfillFrom": ("History", ["How far back"]),
        "engine": ("Memory AI", ["Who builds your memory?"]),
        "subscriptionReservePercent": ("Background work limit", []),
        "memoryTier": ("Memory thinking effort", ["How hard it thinks", "Thinking effort"]),
        "budget.monthlyUsd": ("Spending limit", ["How much may Life spend a month?", "Paid by use"]),
        "preferences.workSpendingStopPercent": ("Task spending limit", []),
        "preferences.importantWorkStopTimes": ("Important task limit", []),
        "preferences.pastMonthWakeDelayMinutes": ("Slowdown at the limit", []),
        "preferences.callsPastSpendingStop": ("Steps after the limit", []),
        "backfillEngine": ("History AI", []),
        "portraitEngine": ("Portrait AI", ["Portraits"]),
        "memoryLanguage": ("Language", ["Life writes in"]),
        "search.semanticModel": ("Search by meaning", []),
        "agentService": ("Automatic work", ["Starts by itself"]),
        "agentService.requestedWorkSince": ("Start only when I ask", ["Only when asked", "Only what I ask for"]),
        "agentService.autoUpdateProviders": ("Agent program updates", []),
        "agentService.defaultSelection": (
            "Agent AI", ["Who runs Ask Life and agents?", "Who answers and works for you?"]
        ),
        "agentService.roleSelections": ("Ask Life AI", []),
        "agentService.scopes": ("AI by project", ["Agent AI by project"]),
        "personal.aboutMe": ("Sensitive topics", ["My views and health"]),
        "personal.personas": ("What each person is like", ["About other people", "Notes about people"]),
        "personal.relationships": ("You and people close to you", []),
        "connector": ("App connections", ["Devices and pairing", "Devices that reach Life"]),
        "connector.origin": ("Remote access", ["Works away from home"]),
        "host.neverSleep": ("Never sleep", ["Stay awake", "May sleep", "When may it sleep?", "Computer sleep"]),
        "updateChecks": ("Updates", ["Check for Life updates", "Up to date", "Keep it that way", "Update by itself"]),
        "updateDownloads": (
            "Download updates ahead", ["Update automatically", "Faster updates", "Automatic downloads"]
        ),
        "openAtLogin": ("Open at login", ["Life starts with the computer"]),
        "backup": ("Backup", ["Backed up", "Backed up last night"]),
        "voice.transcriber": ("Speech to text", ["Your voice becomes text", "Who writes down your voice?"]),
        "voice.keptVoices": ("Whose voices are kept?", ["Recording privacy", "My conversations", "Everyone"]),
        "voice.keptAudio": ("What is kept?", ["Recording privacy", "Words only", "Audio and words"]),
    ]
}
