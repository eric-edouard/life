package com.ericedouard.life.pictures

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import java.time.Instant
import java.time.temporal.ChronoUnit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.junit.Test

class SettingsPictures : Pictures() {
    @Test fun codeAccess() = at("settings-code-access", "Security", "Codes and passwords stays separate from Your Vault.", "security", Light, Wide) {
        scrollTo("Codes and passwords")
        tap("Codes and passwords")
        see("Show codes and passwords")
        see("Keep them ready")
        back()
        see("Your Vault")
    }

    @Test fun home() = at("settings", "Settings", "All good, then the seven areas.", "", Light, life = { withSetup("backup" to "done") }) { see("All good") }

    @Test fun alert() = at("settings-alert", "Settings, something stopped", "One card in place of the title, its fix and its way out; what waits behind it on one line.", "", Light, Dark, LargeText, Wide, life = ::withAlerts) {
        see("Backup stopped")
    }

    @Test fun later() = at("settings-remind-later", "Settings, putting the card away", "Tomorrow, in a week or never.", "", life = ::withAlerts) {
        tapIcon("Remind me later: Backup stopped")
        see("Never remind me")
    }

    @Test fun goWithout() = at("settings-alert-way-out", "Settings, going without backup", "The question before backup is turned off.", "", life = ::withAlerts) {
        tap("Go without")
        see("Turn off backup?")
    }

    @Test fun backup() = at("settings-backup", "Settings, Backup", "Whether copies are made, and the computer’s switch.", "backup", Light, LargeText, life = { withSetup("backup" to "done") }) {
        see("Recordings stay on this phone")
    }

    @Test fun backupStopped() = at("settings-backup-stopped", "Settings, Backup, stopped", "What stopped, its fix, and the switch.", "backup", Light, Dark, life = ::withAlerts) {
        see("Fix backup")
    }

    @Test fun waiting() = at("settings-waiting", "Settings, Waiting for you", "Everything that needs him, each with its button.", "", Light, LargeText, life = ::withAlerts) {
        tap("2 more waiting")
        see("Google stopped working")
    }

    @Test fun setupLeft() = at("settings-finish-setup", "Settings, Finish your setup", "How many steps are left and what the next one gives.", "", Light, Dark, LargeText, life = {
        withSetup("backup" to "done", "google" to "done", "power" to "needed", "reach" to "needed")
    }) { see("Finish your setup") }

    private fun withAlerts() = withSetup("backup" to "broken", "google" to "broken", "power" to "needed")

    /** Life's own settings, with these setup steps in these states. */
    private fun withSetup(vararg states: Pair<String, String>): MadeUpLife {
        val words = mapOf(
            "backup" to ("Backup" to "An encrypted copy of your memory, if your computer breaks"), "google" to ("Google" to "Life knows your mail and your calendar"),
            "power" to ("Never sleep" to "Life works at night, even with the lid closed"), "reach" to ("Use Life away from home" to "Your phone reaches Life from anywhere"),
        )
        val steps = states.map { (id, state) ->
            buildJsonObject { put("id", id); put("label", words.getValue(id).first); put("gain", words.getValue(id).second); put("state", state); put("macStep", id) }
        }
        val settings = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject
        // The same step, as the computer's own list says it.
        val atComputer = settings.getValue("macSteps").jsonArray.map { it.jsonObject }.map { step ->
            val state = states.firstOrNull { JsonPrimitive(it.first) == step["id"] }?.second ?: return@map step
            JsonObject(step + ("status" to JsonPrimitive(state)))
        }
        val changed = mapOf("setupSteps" to JsonArray(steps), "macSteps" to JsonArray(atComputer))
        return MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread, "read_settings" to JsonObject(settings + changed).toString()))
    }

    @Test fun ask() = at("settings-ask", "Settings, Ask for any change", "What he can ask, before he types.", "") {
        tap("Ask for any change")
        see("Only use my computer")
    }

    @Test fun all() = at("settings-all", "All settings", "Every setting, A to Z, with what each is now.", "", Light, LargeText, Wide) {
        tap("Ask for any change")
        tap("All settings")
        see("Search settings")
    }

    @Test fun choice() = at("settings-choice", "Settings, Interruptions", "One of a few choices, what it would have made of yesterday, then what waits quietly.", "interruptions", Light, Dark, LargeText, Wide, life = ::withYesterday) { see("Pick a time") }

    /** Made off, as a channel he turned off in Android's settings reads. */
    @Test fun blockedChannel() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        context.getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel("news", "Other news", NotificationManager.IMPORTANCE_NONE))
        InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
        try {
            at("settings-channel-off", "Settings, Interruptions, one kind off in Android", "The one kind of notification Android blocks, which a tap opens in its settings.", "interruptions", Light, Dark, LargeText, life = ::withYesterday) {
                see("Notifications off in Android settings")
            }
            at("settings-channel-open", "Android’s settings for that kind", "Android's own page for the blocked kind, a tap away.", "interruptions", life = ::withYesterday) {
                tap("Other news")
                waitUntilUnsaid("Notifications off in Android settings")
            }
        } finally {
            context.getSystemService(NotificationManager::class.java).deleteNotificationChannel("news")
        }
    }

    @Test fun exceptions() = at("settings-exceptions", "Settings, Interruptions, exceptions", "His exceptions in his words, a way to add one, and what the choice leaves out.", "interruptions", Light, LargeText, life = ::withYesterday) {
        scrollTo("Add exception")
    }

    @Test fun addException() = at("settings-add-exception", "Add exception", "What he can say, before he types.", "interruptions") {
        scrollTo("Add exception")
        tap("Add exception")
        see("Quiet at dinner")
    }

    @Test fun ownWords() = at("settings-own-words", "One exception", "The instruction as it stands, the words he said, then Save and Remove.", "interruptions", Light, LargeText, life = ::withYesterday) {
        // Past the row, so the floating bar no longer covers it at large text.
        scrollTo("Add exception")
        tap("“Interrupt me about Test Ana, always”")
        see("You said “Always”")
    }

    @Test fun automation() = at("settings-automation", "Settings, Automation", "The one choice, his parts in a sentence, then who does what of three example tasks.", "automation", Light, Dark, LargeText, Wide) { see("Part by part") }

    @Test fun automationQuestion() = at("settings-automation-question", "Settings, Automation, before a change", "What the choice would set, before it is sent.", "automation") {
        tap("Does small tasks")
        see("This sets")
    }

    @Test fun addInstruction() = at("settings-add-instruction", "Add instruction", "A field for his own words.", "automation") {
        scrollTo("Add instruction")
        tap("Add instruction")
        see("In your words")
    }

    @Test fun earlier() = at("settings-earlier", "Earlier instructions", "What he replaced, with its way back and the question before it.", "automation", Light, Dark) {
        scrollTo("Agents and apps")
        tap("Agents and apps")
        scrollTo("Earlier instructions")
        tap("Earlier instructions")
        tap("Restore")
        see("This replaces")
    }

    @Test fun question() = at("settings-question", "Settings, a question before a change", "What turning App connections off does, before it is sent.", "connector", Light, Dark) {
        tap("App connections")
        see("Cancel")
    }

    @Test fun structured() = at("settings-structured", "Settings, Computer alerts", "Where alerts and the nightly report reach him, and by email or not.", "nightlyReportAccount", Light, Dark, LargeText) { see("Connect Google to get it by email") }

    @Test fun todoSignedOut() = at("settings-todo-signed-out", "Settings, To-do list, Google signed out", "What Google refused and its Sign in.", "todoList", Light, Dark, LargeText, life = {
        withAccess("todoList", """{"backend":"google","account":"nora@home.example"}""", """{"state":"google_sign_in"}""")
    }) { seeAccess("Signed out of Google") }

    @Test fun todoDenied() = at("settings-todo-denied", "Settings, To-do list, Reminders not allowed", "What the computer refused and the step that allows it.", "todoList", Light, life = {
        withAccess("todoList", """{"backend":"reminders"}""", """{"state":"reminders_denied","openStep":"permission:reminders"}""")
    }) { see("Timed alarms ring in UTC time."); seeAccess("Reminders isn’t allowed") }

    @Test fun todoUnknown() = at("settings-todo-unknown", "Settings, To-do list, an older computer", "Access is unknown, with no setup to guess.", "todoList", Light, life = {
        withAccess("todoList", """{"backend":"reminders"}""", null)
    }) { seeAccess("Access unknown") }

    @Test fun calendarReadOnly() = at("settings-calendar-read-only", "Settings, New appointments, a calendar Life can only read", "Why nothing is added, without a sign-in.", "appointmentsCalendar", Light, life = {
        withAccess("appointmentsCalendar", """{"account":"nora@home.example","calendar":"Family"}""", """{"state":"calendar_read_only"}""")
    }) { seeAccess("Life can’t add to it") }

    @Test fun calendarAllowed() = at("settings-calendar-allowed", "Settings, New appointments, a calendar Life can add to", "One answer on access, with its tick.", "appointmentsCalendar", Light, life = {
        withAccess("appointmentsCalendar", """{"account":"nora@home.example","calendar":"Family"}""", """{"state":"calendar_editor"}""")
    }) { seeAccess("Life can add to it") }

    private fun Walk.seeAccess(words: String) {
        scrollTo(words)
        check(!has("Access unverified")) { "the unchecked caption stands beside “$words”" }
    }

    /** Life's own settings, with `key` set to `value`, its caption as the read of every setting gives it, and what the
     * computer checked of it. */
    private fun withAccess(key: String, value: String, access: String?): MadeUpLife {
        val caption = when {
            key == "appointmentsCalendar" -> "Google Calendar is set up. Add to calendar blocks busy time with popup reminders only after your tap."
            "google" in value -> "Google Tasks accepts dates only, without alarms."
            else -> "Apple Reminders accepts dates and timed alarms. UTC."
        }
        val settings = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject
        val rows = settings.getValue("settings").jsonArray.map { it.jsonObject }.map { row ->
            if (row["key"] != JsonPrimitive(key)) return@map row
            val checked = access?.let { mapOf("destinationAccess" to Json.parseToJsonElement(it)) }.orEmpty()
            JsonObject(row - (if ("google" in value) setOf("reminderZone") else emptySet()) + ("value" to Json.parseToJsonElement(value)) + ("caption" to JsonPrimitive("$caption Access unverified.")) + checked)
        }
        val changed = JsonObject(settings + ("settings" to JsonArray(rows)))
        return MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread, "read_settings" to changed.toString()))
    }

    @Test fun date() = at("settings-date", "Settings, Photo descriptions", "A day picked in a calendar.", "describePhotos.from", Light, LargeText) { see("Photo descriptions") }

    @Test fun agentAi() = at("settings-agent-ai", "Settings, Agent AI", "Each account with what it keeps and costs, one marked and not in use yet, then the backup.", "agentService.defaultSelection", Light, Dark, LargeText, Wide, life = { withAccounts(62) }) {
        tap("Home account")
        see("Home account, Small, Low")
    }

    @Test fun memoryAi() = at("settings-memory-ai", "Settings, Memory AI", "Which AI builds his memory: what each keeps and costs, side by side.", "engine", Light, Dark, LargeText) { see("OpenRouter") }

    @Test fun spendingLimit() = at("settings-spending-limit", "Settings, Spending limit", "What this month cost against the limit, quick amounts, then any amount.", "budget.monthlyUsd", Light, Dark, LargeText, Wide, life = { withAccounts(62) }) {
        seeSpoken("\$5.80 spent")
    }

    @Test fun limit() = at("settings-limit", "Settings, one limit", "Its number to step or type, its default, and what it does.", "subscriptionReservePercent") { see("Any number") }

    @Test fun modelsByAccount() = at("settings-models", "Settings, the model one account starts with", "Its models, each picked with one tap, then Save.", "agentService.instanceDefaults", life = { withAccounts(62) }) {
        tap("Work account")
        tap("Large")
        see("Save")
    }

    @Test fun agents() = at("settings-agent", "Settings, the agents’ model and effort", "Whose AI runs agents, its model, then how hard it thinks.", "agentService.defaultSelection", Light, LargeText, life = ::withAgents) {
        see("Large")
        scrollTo("High")
    }

    @Test fun workingAgents() = at("settings-agents", "Settings, Agents", "Who works for him, what each is on and where it runs.", "automation", Light, LargeText) {
        scrollTo("Agents and apps")
        tap("Agents and apps")
        tap("Agents")
        see("Active")
    }

    @Test fun workingAgent() = at("settings-agent-page", "Settings, one agent", "Whether it works, its AI account, model and effort.", "automation", Light, Dark, life = ::onStudio) {
        scrollTo("Agents and apps")
        tap("Agents and apps")
        tap("Agents")
        tap("Get Gran's watch mended")
        see("Effort")
    }

    @Test fun aiUsage() = at("settings-ai-usage", "Settings, AI usage", "What is left on each account with its pace, then what Life itself used.", "ai-usage", Light, Dark, LargeText, Wide, life = { withAccounts(62) }) {
        seeSpoken("38% left")
    }

    @Test fun aiUsedUp() = at("settings-ai-used-up", "Settings, AI usage, one account used up", "What is paused, and the one tap to another account.", "ai-usage", Light, LargeText, life = { withAccounts(100) }) {
        see("Use Spare")
    }

    @Test fun aiAccount() = at("settings-ai-account", "Settings, one AI account", "Each of its limits, when it resets, and its saved resets.", "ai-usage", Light, Dark, life = { withAccounts(62) }) {
        tapSpoken("Work, Ask Life and agents")
        see("Saved resets")
    }

    @Test fun aiReset() = at("settings-ai-reset", "Settings, using a saved reset", "What it does and how many are left, before anything is sent.", "ai-usage", Light, LargeText, life = { withAccounts(62) }) {
        tapSpoken("Work, Ask Life and agents")
        scrollTo("Saved resets")
        tapIcon("Use, 2 saved resets")
        see("Use it")
    }

    @Test fun aiAccounts() = at("settings-ai-accounts", "Settings, AI accounts", "Every account, whose work it does and what is left.", "ai-usage", life = { withAccounts(62) }) {
        scrollTo("Accounts and models")
        tap("Accounts and models")
        scrollTo("AI accounts")
        tap("AI accounts")
        see("Spare")
    }

    @Test fun networks() = at("settings-networks", "Settings, Messaging networks", "Each network: signed in, signed out, turned off or never set up.", "messaging", Light, Dark, LargeText, life = ::withNetworks) { see("Telegram") }

    @Test fun network() = at("settings-network", "Settings, one messaging network", "Its sign-in, how its drafts notify him, then what people see.", "messaging", Light, LargeText, life = ::withNetworks) {
        tap("WhatsApp")
        scrollTo("Send read receipts")
    }

    @Test fun networkSignIn() = at("settings-network-sign-in", "Signing in to a network", "What it asks, in its own words, and another way to sign in.", "messaging", Light, Dark, LargeText, life = { withNetworks("reconnect_messaging_network_step") }) {
        tap("LINE")
        tap("Reconnect")
        see("Phone number")
    }

    @Test fun networkCode() = at("settings-network-code", "Signing in to a network, a code to type elsewhere", "The code to copy, and that his computer waits.", "messaging", Light, LargeText, life = { withNetworks("reconnect_messaging_network_display") }) {
        tap("LINE")
        tap("Reconnect")
        see("ABCD-EFGH")
    }

    @Test fun networkQr() = at("settings-network-qr", "Signing in to a network, a QR code", "The code another phone scans, black on white in dark mode too.", "messaging", Light, Dark, life = { withNetworks("network_sign_in_step_display") }) {
        tap("LINE")
        tap("Reconnect")
        seeSpoken("LINE sign-in QR code")
    }

    @Test fun chatFilters() = at("settings-chat-filters", "Settings, Chat filters", "Each filter in his words, with what it keeps out.", "phone", Light, LargeText, life = ::withChatFilters) {
        scrollTo("Text and messaging")
        tap("Text and messaging")
        scrollTo("Chat filters")
        tap("Chat filters")
        see("Football groups")
    }

    @Test fun chatFilter() = at("settings-chat-filter", "One chat filter", "Its words, its switch, the chats it keeps out with why, and Remove.", "phone", Light, Dark, LargeText, life = ::withChatFilters) {
        scrollTo("Text and messaging")
        tap("Text and messaging")
        scrollTo("Chat filters")
        tap("Chat filters")
        tap("Football groups")
        see("Keep in my list")
    }

    private fun withChatFilters(): MadeUpLife {
        fun chat(ref: String, name: String, why: String) =
            """{"ref":"chat:whatsapp|$ref","name":"$name","source":"whatsapp","caught":[{"filter":"cf_a","why":"$why"}]}"""
        return MadeUpLife(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_chat_list" to """{"version":"1","networkReach":[],"filters":[{"id":"cf_a","words":"Football groups","on":true,"caught":2,"toRead":12},{"id":"cf_b","words":"Delivery updates","on":false,"caught":0,"toRead":0}],"chats":[${chat("1", "Sunday five-a-side", "A group that plans football matches.")},${chat("2", "Cup final bets", "A group about football scores.")}],"earlier":null}""",
            ),
        )
    }

    private fun withNetworks() = withNetworks("reconnect_messaging_network_step")

    private fun withNetworks(signIn: String): MadeUpLife {
        fun reach(source: String, label: String, state: String) =
            """{"source":"$source","label":"$label","unread":0,"state":"$state","notify":"quiet","signals":{"readReceipts":false,"typing":false},"takes":{"readReceipts":true,"typing":true}}"""
        fun network(source: String, label: String, rest: String) =
            """{"id":"network:$source","name":"$label","group":"messaging","icon":"$source","requirements":[],$rest}"""
        return MadeUpLife(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_chat_list" to """{"version":"1","chats":[],"networkReach":[${reach("whatsapp", "WhatsApp", "ready")},${reach("line", "LINE", "signed_out")}]}""",
                "reconnect_messaging_network" to MadeUpLife.fixture(signIn)!!,
                "read_integrations" to "[" + listOf(
                    network("whatsapp", "WhatsApp", """"state":"working","setup":"connected","holds":"48,000 messages since 2014""""),
                    network("line", "LINE", """"state":"waiting_on_user","setup":"sign_in_again","needsSignIn":true,"canReconnectFromPhone":true,"why":"LINE signed this computer out.""""),
                    network("telegram", "Telegram", """"state":"off","setup":"off""""),
                    network("instagram", "Instagram", """"state":"off","setup":"offered""""),
                ).joinToString(",") + "]",
            ),
        )
    }

    @Test fun sounds() = at("settings-sounds", "Settings, Sounds", "Each kind, each messaging app, then who has their own sound.", "interruptions/sounds", Light, Dark, LargeText, life = ::withSounds) {
        see("Questions from Life")
        scrollTo("Nora")
    }

    @Test fun sound() = at("settings-sound", "Settings, one person’s sound", "Every sound to pick, each with its play button.", "interruptions/sounds", Light, Dark, life = ::withSounds) {
        scrollTo("Nora")
        tap("Nora Lindqvist")
        see("Same as other messages")
    }

    private fun withSounds(): MadeUpLife {
        val (drop, knock, bell) = listOf("snd_0000000000000001", "snd_0000000000000002", "snd_0000000000000003")
        val settings = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject
        val rows = settings.getValue("settings").jsonArray.map { row ->
            when (row.jsonObject["key"]) {
                JsonPrimitive("phone.notificationSounds") -> JsonObject(
                    row.jsonObject + Json.parseToJsonElement(
                        """{"value":{"message":"$drop","reminder":"$bell"},"isChanged":true,
                        "sounds":[{"id":"$bell","name":"Soft bell"},{"id":"$drop","name":"Water drop"},{"id":"$knock","name":"Two knocks"}]}""",
                    ).jsonObject,
                )
                JsonPrimitive("messaging.messageNotifications") -> JsonObject(row.jsonObject + ("value" to buildJsonObject { put("whatsapp", true) }))
                else -> row
            }
        }
        val own = """{"people":[{"ref":"person:nora","name":"Nora Lindqvist","partyKind":"person","picture":null,"sound":"$knock"}],
            "chats":[{"ref":"chat:whatsapp|crew@g.us","name":"Climbing crew","source":"whatsapp","isGroup":true,"picture":null,"sound":"default"}],
            "sources":{"whatsapp":"$drop"}}"""
        fun reach(source: String, label: String) = """{"source":"$source","label":"$label","state":"ready"}"""
        return MadeUpLife(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_settings" to JsonObject(settings + mapOf("settings" to JsonArray(rows), "ownSounds" to Json.parseToJsonElement(own))).toString(),
                "read_chat_list" to """{"version":"1","chats":[],"networkReach":[${reach("whatsapp", "WhatsApp")},${reach("line", "LINE")}]}""",
            ),
        )
    }

    private fun withYesterday() = MadeUpLife(
        mapOf(
            "read_life_conversation" to MadeUpDay.thread,
            "read_settings" to JsonObject(
                Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject +
                    ("yesterday" to Json.parseToJsonElement(MadeUpLife.fixture("read_settings_yesterday")!!)),
            ).toString(),
        ),
    )

    private fun withAgents() = MadeUpLife(
        mapOf(
            "read_life_conversation" to MadeUpDay.thread,
            "read_settings" to buildJsonObject {
                Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject.forEach { (name, held) ->
                    put(name, if (name != "settings") held else JsonArray(held.jsonArray.map(::offeringAgents)))
                }
            }.toString(),
        ),
    )

    private fun offeringAgents(setting: JsonElement): JsonElement =
        if (setting.jsonObject["key"] != JsonPrimitive("agentService.defaultSelection")) setting
        else JsonObject(
            setting.jsonObject + mapOf(
                "value" to buildJsonObject {
                    put("instanceId", "work")
                    put("model", "large")
                    putJsonArray("options") { add("Low") }
                },
                "choices" to JsonArray(
                    setting.jsonObject.getValue("choices").jsonArray + agent("Home account", "small", "Small", "Low") +
                        agent("Work account", "small", "Small", "Low") + agent("Work account", "large", "Large", "Low") + agent("Work account", "large", "Large", "High"),
                ),
            ),
        )

    private fun agent(account: String, model: String, name: String, effort: String) = buildJsonObject {
        val id = account.substringBefore(' ').lowercase()
        put("label", "$account, $name, $effort")
        putJsonObject("agent") { put("account", account); put("instanceId", id); put("modelId", model); put("model", name); put("effort", effort) }
        putJsonObject("value") { put("instanceId", id); put("model", model); putJsonArray("options") { add(effort) } }
    }

    /** The shared fixture's agents, on the account it offers. */
    private fun onStudio() = MadeUpLife(
        mapOf(
            "read_life_conversation" to MadeUpDay.thread,
            "read_registered_agents" to MadeUpLife.fixture("read_registered_agents")!!.replace("\"runtime\": \"claude\"", "\"runtime\": \"studio\""),
        ),
    )

    /** Two made-up accounts, the first `used` percent used. */
    private fun withAccounts(used: Int): MadeUpLife {
        fun at(hours: Long) = Instant.now().plusSeconds(hours * 3600).truncatedTo(ChronoUnit.HOURS).toString()
        fun window(id: String, label: String, used: Int, hours: Long, minutes: Int) =
            """{"id":"$id","kind":"other","label":"$label","usedPercent":$used,"resetsAt":"${at(hours)}","windowDurationMins":$minutes}"""
        val overview = """
            {"memory":{"provider":"OpenRouter","engine":"openrouter"},
             "askLife":{"effective":"Work · Large","instanceId":"work"},"agents":{"effective":"Work · Large","instanceId":"work"},
             "accounts":[
               {"instanceId":"work","driver":"claudeAgent","label":"Work","checkedAt":"${at(0)}","savedResets":{"count":2,"nextExpiresAt":"${at(300)}"},
                "windows":[${window("s", "Session", used, 3, 300)},${window("w", "Week", 20, 70, 10080)}]},
               {"instanceId":"home","driver":"codex","label":"Spare","checkedAt":"${at(0)}","windows":[${window("w", "Week", 12, 70, 10080)}]}]}
        """
        val settings = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject
        val rows = JsonArray(settings.getValue("settings").jsonArray.map(::offeringAgents))
        val spending = """
            {"byKind":[{"kind":"night","tokens":18000000},{"kind":"agents","tokens":9000000}],"month":{"amount":5.8,"currency":"USD"},
             "openRouter":{"creditLeft":{"amount":14.2,"currency":"USD"},"memoryAndVoice":{"meteredUsageCost":{"amount":5.8,"currency":"USD"}}}}
        """
        return MadeUpLife(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread, "read_model_spending" to spending,
                "read_settings" to JsonObject(settings + mapOf("settings" to rows, "aiOverview" to Json.parseToJsonElement(overview))).toString(),
            ),
        )
    }
}
