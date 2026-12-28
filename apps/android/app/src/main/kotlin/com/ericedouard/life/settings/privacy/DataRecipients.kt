package com.ericedouard.life.settings.privacy

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import com.ericedouard.life.settings.ai.AccountShare
import com.ericedouard.life.settings.ai.AiCatalog
import com.ericedouard.life.settings.ai.AiOverview
import com.ericedouard.life.settings.agents.RegisteredAgents
import com.ericedouard.life.settings.OpenRouterRetention
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.OpenRouterRetention
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.OpenRouterRetention
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.items
import com.ericedouard.life.settings.parts
import com.ericedouard.life.settings.text

private fun AiOverview.driver(id: String): String? = account(id)?.driver

/** What runs an account, by its driver, else by its id: a signed-out one may not be listed. */
private fun AiOverview.runner(id: String): Product? = Product.of(if (id == AccountShare.MEMORY) memory.engine else driver(id)) ?: Product.of(id)

/** Someone outside his computer who receives some of his data now (SECURITY.md, "What leaves the Mac"). */
data class DataRecipient(
    val id: String, val name: String, val kind: Kind,
    /** What it gets, in a few words. */
    val gets: String,
    val product: Product?,
    val buildsMemory: Boolean = false, val runsAgents: Boolean = false,
    /** It runs some agents or projects only, not his usual ones. */
    val isForSome: Boolean = false,
    /** It reads his older history and what he imports. */
    val readsHistory: Boolean = false,
    /** It draws the portraits on people's pages. */
    val drawsPortraits: Boolean = false,
    /** Ask Life runs on it: it also translates what others write him. */
    val isAskLife: Boolean = false,
) {
    enum class Kind { Ai, Microsoft, Google, Developer }

    /** Everyone who receives something, and in words what Life couldn't read, so a gap is never drawn as nobody. */
    data class Everyone(val recipients: List<DataRecipient>, val unknown: List<String>)

    companion object {
        const val SCOPES = "agentService.scopes"
        val speechKeys = listOf("voice.transcriber", "voice.heyLifeTranscriber")
        /** Who reads his older history and imports where he picked one; not picked, the memory's own AI. */
        const val HISTORY = "backfillEngine"
        /** Who draws the portraits where he picked one: only Claude does. Not picked, only a memory on Claude draws them. */
        const val PORTRAITS = "portraitEngine"

        /** `isPushed`: Google brings this phone Life’s notifications (`PushToken.isKnownToGoogle`). */
        fun all(view: SettingsView, agents: RegisteredAgents?, isPushed: Boolean = false, shown: (Setting) -> JsonElement?): Everyone {
            fun held(key: String) = view.setting(key)?.let { setting -> shown(setting)?.takeIf(setting::isKnown) }
            val overview = view.aiOverview
            val recipients = overview?.let(::usual).orEmpty().toMutableList()
            val unknown = mutableListOf<String>()
            if (overview == null) unknown += "your AI"
            if (view.setting(SCOPES) != null && held(SCOPES) == null) unknown += "AI for some projects"
            // Unreadable, its empty list says nothing about who they run on; off, there are none.
            if (agents == null || agents.agentService == RegisteredAgents.Service.Unreadable) unknown += "AI for some agents"
            for (id in others(held(SCOPES), agents)) {
                if (recipients.any { it.id == id } || id == overview?.askLife?.instanceId || id == overview?.agents?.instanceId) continue
                val company = company(id, overview)
                // One company is one recipient, whichever of his logins it works on and whatever he calls them.
                val same = recipients.indexOfFirst { company != null && company(it.id, overview) == company }
                if (same < 0) {
                    val label = agents?.choices?.firstOrNull { it.instanceId == id }?.label
                    val name = company?.company ?: label ?: Product.of(id)?.company ?: "Another AI"
                    recipients += DataRecipient(
                        id, name, Kind.Ai, "Some agents’ work", overview?.runner(id) ?: Product.of(id), runsAgents = true, isForSome = true,
                    )
                } else if (!recipients[same].runsAgents) {
                    recipients[same] = recipients[same].copy(gets = "Messages, notes, some agents’ work", runsAgents = true, isForSome = true)
                }
            }
            if (view.setting(HISTORY) != null && held(HISTORY) == null) {
                unknown += "AI for older history"
            } else {
                (held(HISTORY)?.text ?: overview?.memory?.engine)?.let { recipients.addHistory(it, view, overview) }
            }
            if (view.setting(PORTRAITS) != null && held(PORTRAITS) == null) unknown += "AI for portraits"
            // With no Histories none is drawn; unread, they count as on.
            if ((held(PORTRAITS)?.text == "claude" || overview?.memory?.engine == "claude") && held("personal.histories") != JsonNull) {
                val claude = recipients.indexOfFirst { company(it.id, overview) == Product.Claude }
                if (claude >= 0) recipients[claude] = recipients[claude].copy(drawsPortraits = true)
                else recipients += DataRecipient("claude", "Claude", Kind.Ai, "People, for their portraits", Product.Claude, drawsPortraits = true)
            }
            val speech = speech(::held)
            if (speech.isNotEmpty()) {
                recipients += DataRecipient("microsoft", "Microsoft", Kind.Microsoft, speech.singleOrNull() ?: "Some speech", Product.Microsoft)
            }
            if (speechKeys.any { held(it) == null }) unknown += if (speech.isEmpty()) "speech to text" else "some speech to text"
            val google = if (isPushed) "Notification ids, code scanner, location help" else "Code scanner and location help"
            recipients += DataRecipient("google", "Google", Kind.Google, google, Product.Google)
            val reports = SettingsMap.reports.mapNotNull(::held)
            val on = reports.count { it.isOn }
            if (on > 0) {
                val gets = if (on == SettingsMap.reports.size) "Usage and diagnostics" else "Some diagnostics"
                recipients += DataRecipient("developer", "Life’s developer", Kind.Developer, gets, product = null)
            }
            if (reports.size < SettingsMap.reports.size) unknown += "usage and diagnostics"
            return Everyone(recipients, unknown)
        }

        /** `engine` reads his older history: one more thing its company receives, or a recipient of its own. */
        private fun MutableList<DataRecipient>.addHistory(engine: String, view: SettingsView, overview: AiOverview?) {
            val product = Product.of(engine)
            val same = indexOfFirst { if (it.buildsMemory) overview?.memory?.engine == engine else product != null && company(it.id, overview) == product }
            if (same < 0) {
                val name = product?.company ?: view.setting(HISTORY)?.choices?.firstOrNull { it.value.text == engine }?.label ?: "Another AI"
                add(DataRecipient(engine, name, Kind.Ai, "Older messages and imports", product, readsHistory = true))
            } else {
                val gets = this[same].gets
                this[same] = this[same].copy(gets = if (this[same].buildsMemory) gets else "Older messages, ${gets.replaceFirstChar(Char::lowercase)}", readsHistory = true)
            }
        }

        /** What an AI never gets. Speech on its way to Microsoft passes through OpenRouter, so recordings are named only
         * where every choice of speech was read and keeps them home. Null for one that runs agents: they can read anything. */
        fun notShared(recipient: DataRecipient, held: (String) -> JsonElement?): String? {
            if (recipient.runsAgents) return null
            val mayCarrySpeech = recipient.product == Product.OpenRouter && (speech(held).isNotEmpty() || speechKeys.any { held(it) == null })
            return if (mayCarrySpeech) "The pictures in your photo library" else "Recordings, and the pictures in your photo library"
        }

        /** The speech that goes to Microsoft; none when it all stays on his devices, or Life couldn't say. */
        fun speech(held: (String) -> JsonElement?): List<String> = listOfNotNull(
            when (held("voice.transcriber")?.text) {
                "mai" -> "All recordings"
                "hybrid" -> "Recordings in some languages"
                else -> null
            },
            "“Hey Life” questions".takeIf { held("voice.heyLifeTranscriber")?.text == "mai" },
        )

        /** What Microsoft gets, then what it never does. A cloud choice for transcripts takes chat voice notes too. */
        fun microsoft(held: (String) -> JsonElement?): Pair<List<String>, String> {
            val hearsChats = held("voice.transcriber")?.text.let { it == "mai" || it == "hybrid" }
            val gets = speech(held) + listOfNotNull("Voice messages in your chats".takeIf { hearsChats }) + "Your custom words, so names are spelled right"
            return gets to if (hearsChats) "Your written messages and notes" else "Your messages and notes"
        }

        /** What Google gets, then what it never does. */
        fun google(isPushed: Boolean): Pair<List<String>, String> {
            val scanner = "How its code scanner is used, when you scan a pairing code"
            val location = "Nearby Wi-Fi and mobile signals, to find where you are, if you allow location and Android’s Location accuracy is on"
            val code = "The pairing code. The scanner reads it on this phone"
            if (!isPushed) return listOf(scanner, location) to code
            return listOf(
                scanner,
                location,
                "Each notification’s kind, level and ids, to bring it to this phone",
                "This phone’s internet address, brand, model, kind and Android version",
                "An id it makes for Life on this phone, Life’s version and where you installed it from, and the versions of Google’s notification code in it",
            ) to "$code. Your words: no notification carries any"
        }

        /** What the memory's AI gets of the phone's health and photos, for the sources that are on: never an image. */
        fun fromPhone(held: (String) -> JsonElement?): String? {
            val on = held("sources")?.items?.mapNotNull { it.text }.orEmpty()
            val photos = "your photos’ places, dates, words and names".takeIf { "photos" in on }
            if ("apple-health" !in on) return photos?.replaceFirstChar(Char::uppercase)
            return listOfNotNull("Sleep and workouts", photos).joinToString(", and ")
        }

        /** Who really receives what an account is sent, by what runs it and never by its name: he may call a Codex account
         * "Claude". Null when this app can't tell, and for OpenCode and Pi, which pass it on to any company he set: such an
         * account is a recipient of its own. */
        private fun company(id: String, overview: AiOverview?): Product? =
            (overview?.runner(id) ?: Product.of(id))?.takeIf { it != Product.OpenCode && it != Product.Pi }

        /** The memory's AI, Ask Life's and the agents' usual one. */
        private fun usual(overview: AiOverview): List<DataRecipient> {
            val all = mutableListOf(
                DataRecipient(
                    AccountShare.MEMORY, company(AccountShare.MEMORY, overview)?.company ?: overview.memory.provider, Kind.Ai,
                    "New messages, notes, talks", overview.runner(AccountShare.MEMORY), buildsMemory = true,
                ),
            )
            for (use in listOf(overview.askLife, overview.agents)) {
                val id = use.instanceId ?: continue
                if (all.any { it.id == id }) continue
                val company = company(id, overview)
                val same = all.indexOfFirst { company != null && company(it.id, overview) == company }
                if (same >= 0) {
                    if (all[same].buildsMemory) all[same] = all[same].copy(gets = "Messages, notes, questions", runsAgents = true)
                } else {
                    val label = overview.accounts?.firstOrNull { it.instanceId == id }?.label ?: use.effective.substringBefore(" · ")
                    all += DataRecipient(id, company?.company ?: label, Kind.Ai, "Questions and tasks", overview.runner(id), runsAgents = true)
                }
            }
            // Read first above, Ask Life's account is its own row or went into the memory's.
            overview.askLife.instanceId?.let { id ->
                val at = all.indexOfFirst { it.id == id }.coerceAtLeast(0)
                all[at] = all[at].copy(isAskLife = true)
            }
            return all
        }

        /** The accounts of agents and projects set apart from his usual one. */
        private fun others(scopes: JsonElement?, agents: RegisteredAgents?): List<String> {
            val ofProjects = scopes?.parts.orEmpty().toSortedMap().values.mapNotNull { it.parts["selection"]?.parts?.get("instanceId")?.text }
            return (ofProjects + agents?.agents.orEmpty().filter { !it.isOver && !it.isStopped }.map { it.runtime }).filter { it.isNotEmpty() }.distinct()
        }

        /** How long an account keeps what it reads, by what runs it. */
        fun dataKept(recipient: DataRecipient, overview: AiOverview?): String =
            AiCatalog.dataKeptOf(
                if (recipient.buildsMemory) overview?.memory?.engine
                else if (recipient.runsAgents) overview?.driver(recipient.id)
                else recipient.id,
            )

        /** How long an account keeps what it reads, following the chosen OpenRouter model when OpenRouter is used. */
        fun dataKept(recipient: DataRecipient, view: SettingsView, shown: (Setting) -> JsonElement?): String {
            fun held(key: String) = view.setting(key)?.let { setting -> shown(setting)?.takeIf(setting::isKnown) }
            val overview = view.aiOverview
            val usesMemoryOpenRouter = (recipient.buildsMemory && overview?.memory?.engine == "openrouter") ||
                (recipient.readsHistory && (held(HISTORY)?.text == "openrouter" || (held(HISTORY) == null && overview?.memory?.engine == "openrouter")))
            val usesAgentsOpenRouter = recipient.runsAgents && (recipient.id == "pi" || overview?.driver(recipient.id) == "pi")
            if (usesMemoryOpenRouter || usesAgentsOpenRouter) {
                val retentions = listOfNotNull(
                    view.memoryOpenRouterRetention(held(SettingsMap.OPENROUTER_MODEL)).takeIf { usesMemoryOpenRouter },
                    view.agentsOpenRouterRetention(held(SettingsMap.AGENT_AI)).takeIf { usesAgentsOpenRouter },
                )
                val worst = when {
                    retentions.any { it.mayKeepCopy } -> OpenRouterRetention.Flagged
                    retentions.any { it == OpenRouterRetention.Unknown } -> OpenRouterRetention.Unknown
                    retentions.any { it == OpenRouterRetention.Nothing } -> OpenRouterRetention.Nothing
                    else -> null
                }
                return AiCatalog.dataKeptOf("openrouter", worst)
            }
            return dataKept(recipient, overview)
        }
    }
}

/** A product or company the data map draws in its own colour, by Life's id for it (the iPhone's `KnownProduct`). Any other, and a black brand, is in ink.
 * `company`: what an AI account it runs is called. */
enum class Product(val id: String, val company: String? = null, val dark: Long? = null, val light: Long? = null) {
    Whatsapp("whatsapp", null, 0xFF25D366, 0xFF0F8F4C),
    Imessage("imessage", null, 0xFF34DA50, 0xFF1C9C38),
    Phone("phone", null, 0xFF34DA50, 0xFF1C9C38),
    Line("line", null, 0xFF06C755, 0xFF04963F),
    Telegram("telegram", null, 0xFF2AABEE, 0xFF1C82B8),
    Messenger("messenger", null, 0xFF4E8DFF, 0xFF0866FF),
    Instagram("instagram", null, 0xFFF0568F, 0xFFC32A78),
    Linkedin("linkedin", null, 0xFF4B9BE8, 0xFF0A66C2),
    Mail("mail", null, 0xFF4AA8FF, 0xFF1677D8),
    Gmail("gmail", null, 0xFFEA5A4C, 0xFFD93025),
    Notes("notes", null, 0xFFFFD257, 0xFFB07A00),
    Photos("photos", null, 0xFFEF7FA6, 0xFFC2467A),
    Health("apple-health", null, 0xFFFF6189, 0xFFD6275C),
    ScreenTime("screen", null, 0xFF8F8BFF, 0xFF5650D6),
    Git("git", null, 0xFFF4573F, 0xFFD8321F),
    Pendant("voice", null, 0xFFC4C7CF, 0xFF555963),
    AgentReports("agent", null, 0xFF9AA8EC, 0xFF33468F),
    Claude("claude", "Claude", 0xFFD97757, 0xFFC15F3C),
    Chatgpt("chatgpt", "ChatGPT"),
    OpenRouter("openrouter", "OpenRouter", 0xFFA9B7CE, 0xFF56657D),
    AllModels("allmodels"),
    Antigravity("antigravity", "Antigravity", 0xFF6F9BD3, 0xFF3F74B5),
    Cursor("cursor", "Cursor"),
    OpenCode("opencode", "OpenCode"),
    Pi("pi", "Pi"),
    Kiro("kiro", "Kiro", 0xFFA97BFF, 0xFF8036F0),
    Grok("grok", "Grok"),
    Gemini("gemini", "Gemini", 0xFFAB95D1, 0xFF7A5FA3),
    Microsoft("microsoft", null, 0xFF3AA0EE, 0xFF0078D4),
    Google("google", null, 0xFF6BA0FF, 0xFF3B78E7);

    companion object {
        /** By a source or network, a memory AI, T3's driver of an account, or T3's id of one added later, `<driver>_<12 hex>`. */
        fun of(id: String?): Product? = when (val driver = id?.substringBefore('_')) {
            null -> null
            "claudeAgent" -> Claude
            "codex" -> Chatgpt
            else -> entries.firstOrNull { it.id == driver }
        }
    }
}
