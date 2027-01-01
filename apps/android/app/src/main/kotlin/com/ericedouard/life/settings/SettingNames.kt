package com.ericedouard.life.settings

/**
 * What a person calls each setting (`docs/design/2026-12-22-settings/wording.md`), as the iPhone does
 * (`LifeWire/Models/SettingNames.swift`): its one name on the phone where Life's own is longer or vaguer, and the older
 * names search still finds. A key missing here keeps Life's name, so a new setting needs no app release.
 */
internal object SettingNames {
    data class Name(val name: String, val also: List<String> = emptyList())

    /** A choice's name on the phone, where Life's own differs. */
    val choices: Map<String, Map<String, String>> = mapOf(
        "engine" to mapOf("Codex" to "ChatGPT"),
        "backfillEngine" to mapOf("Codex" to "ChatGPT", "Same as AI" to "Same as Memory AI"),
        "portraitEngine" to mapOf("Same as AI" to "Same as Memory AI"),
        "openrouter.speed" to mapOf("Balanced (fp8)" to "Balanced"),
        "agentService.roleSelections" to mapOf("Use Agents run on" to "Same as agents"),
    )

    /** What leaving a setting empty means; "Not set" for any other. */
    val unset: Map<String, String> = mapOf(
        "phone.notificationWording" to "Usual wording",
        "phone.notificationSounds" to SoundPlace.DEFAULT_NAME,
        "agentService.instanceDefaults" to "Each account’s own",
        "agentService.scopes" to "None",
        "deviceNames" to "None",
        "screen.excludedApps" to "None",
        "agentService.claudeLogin" to "Standard login",
    )

    /** What Life keeps and this app does nothing with yet: each says so under its control. Whoever builds one takes it out. */
    val notOnAndroid: Set<String> = emptySet()

    const val NOT_YET = "Not on Android yet"

    val all: Map<String, Name> = mapOf(
        "phone.notificationWording" to Name("Notification wording", listOf("Notification previews")),
        "phone.notificationSounds" to Name("Sounds", listOf("Notification sounds", "Ringtone", "Tone", "Alert sound")),
        "reporting.diagnostics" to Name("Error reports", listOf("Help improve Life", "Life’s maker", "Share diagnostics", "Usage and diagnostics", "Send a report")),
        "reporting.analytics" to Name("Feature use"),
        "reporting.setup" to Name("Setup progress"),
        "preferences.minInterruptImpact" to Name("Interruptions", listOf("When may Life interrupt you?")),
        "openAppAfterMinutes" to Name("Upload reminder"),
        "nightlyReportAccount" to Name("Computer alerts", listOf("Nightly report", "Emails")),
        "messaging.agentReplies" to Name("Draft replies", listOf("Drafts my replies")),
        "messaging.readReceipts" to Name("Read receipts", listOf("Let people see I read and type", "Read receipts and typing")),
        "messaging.typing" to Name("Typing"),
        "phone.appearance" to Name("Appearance", listOf("How should Life look?")),
        "phone.haptics" to Name("Haptics", listOf("Small taps you can feel")),
        "autoAdd" to Name("New to-dos", listOf("To-dos I mention")),
        "appointmentsCalendar" to Name("New appointments", listOf("Calendar")),
        "payments.payWith" to Name("Payment apps"),
        "phone.pendantLight" to Name("Light brightness", listOf("How bright should it glow?")),
        "phone.noPendant" to Name("Use without a pendant"),
        "vocabulary" to Name("Custom words", listOf("Words to spell right")),
        "voice.pressInstruction" to Name("When I press the button"),
        "voice.heyLife" to Name("Hey Life", listOf("Answer to “Hey Life”")),
        "voice.heyLifeCheck" to Name("Whose voice counts", listOf("Hey Life voice check")),
        "voice.heyLifeThreshold" to Name("Hey Life sensitivity"),
        "voice.heyLifeTranscriber" to Name("“Hey Life” questions"),
        "voice.speakers" to Name("Speaker names", listOf("Who is speaking")),
        "voiceNaming" to Name("Suggested speaker names"),
        "voiceGuessesShown" to Name("Show suggested names"),
        "sources" to Name("Data sources", listOf("What does Life read?", "What Life knows", "Your data")),
        "backfillFrom" to Name("History", listOf("How far back")),
        "engine" to Name("Memory AI", listOf("Who builds your memory?")),
        "subscriptionReservePercent" to Name("Background work limit"),
        "memoryTier" to Name("Memory thinking effort", listOf("How hard it thinks", "Thinking effort")),
        "budget.monthlyUsd" to Name("Spending limit", listOf("How much may Life spend a month?", "Paid by use")),
        "preferences.workSpendingStopPercent" to Name("Task spending limit"),
        "preferences.importantWorkStopTimes" to Name("Important task limit"),
        "preferences.pastMonthWakeDelayMinutes" to Name("Slowdown at the limit"),
        "preferences.callsPastSpendingStop" to Name("Steps after the limit"),
        "backfillEngine" to Name("History AI"),
        "portraitEngine" to Name("Portrait AI", listOf("Portraits")),
        "memoryLanguage" to Name("Language", listOf("Life writes in")),
        "search.semanticModel" to Name("Search by meaning"),
        "agentService" to Name("Automatic work", listOf("Starts by itself")),
        "agentService.requestedWorkSince" to Name("Start only when I ask", listOf("Only when asked", "Only what I ask for")),
        "agentService.autoUpdateProviders" to Name("Agent program updates"),
        "agentService.defaultSelection" to Name("Agent AI", listOf("Who runs Ask Life and agents?", "Who answers and works for you?")),
        "agentService.roleSelections" to Name("Ask Life AI"),
        "agentService.scopes" to Name("AI by project", listOf("Agent AI by project")),
        "personal.aboutMe" to Name("Sensitive topics", listOf("My views and health")),
        "personal.personas" to Name("What each person is like", listOf("About other people", "Notes about people")),
        "personal.relationships" to Name("You and people close to you"),
        "connector" to Name("App connections", listOf("Devices and pairing", "Devices that reach Life")),
        "connector.origin" to Name("Remote access", listOf("Works away from home")),
        "host.neverSleep" to Name("Never sleep", listOf("Stay awake", "May sleep", "When may it sleep?", "Computer sleep")),
        "updateChecks" to Name("Updates", listOf("Check for Life updates", "Up to date", "Keep it that way", "Update by itself")),
        "updateDownloads" to Name("Download updates ahead", listOf("Update automatically", "Faster updates", "Automatic downloads")),
        "openAtLogin" to Name("Open at login", listOf("Life starts with the computer")),
        "backup" to Name("Backup", listOf("Backed up", "Backed up last night")),
        "voice.transcriber" to Name("Speech to text", listOf("Your voice becomes text", "Who writes down your voice?")),
        "voice.keptVoices" to Name("Whose voices are kept?", listOf("Recording privacy", "My conversations", "Everyone")),
        "voice.keptAudio" to Name("What is kept?", listOf("Recording privacy", "Words only", "Audio and words")),
    )
}
