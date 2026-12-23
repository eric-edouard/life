package com.ericedouard.life.settings

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull

/** Which AI Life runs on (`read_settings`' `aiOverview`), as far as this app reads it. */
@Serializable data class AiOverview(val memory: Memory, val askLife: Use, val agents: Use, val accounts: List<Account>? = null) {
    @Serializable data class Memory(val provider: String, val engine: String? = null, val usage: Usage? = null)

    /** Of the memory's own login; `resetsAt`: an instant. */
    @Serializable data class Usage(val usedPercent: Double, val resetsAt: String? = null)

    /** `effective`: the account's name, then its model, with a dot between. */
    @Serializable data class Use(val effective: String, val instanceId: String? = null)

    /** `driver`: what runs it. */
    @Serializable data class Account(val instanceId: String, val driver: String, val label: String)

    fun driver(id: String): String? = accounts?.firstOrNull { it.instanceId == id }?.driver

    /** What runs an account, by its driver, else by its id: a signed-out one may not be listed. */
    fun runner(id: String): Product? = Product.of(if (id == MEMORY) memory.engine else driver(id)) ?: Product.of(id)

    companion object {
        /** The memory's own account, never one of `accounts`. */
        const val MEMORY = "memory"
    }
}

/** His agents (`read_registered_agents`), as far as the data map reads them. */
@Serializable data class RegisteredAgents(
    val agents: List<Agent>, val choices: List<Choice> = emptyList(),
    /** Where the next page starts; null on the last. */
    val next: String? = null,
) {
    @Serializable data class Agent(val runtime: String, val status: String) {
        val isWorking get() = status !in listOf("ended", "handed_over", "stopped")
    }

    @Serializable data class Choice(val instanceId: String, val label: String)
}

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

        fun all(view: SettingsView, agents: RegisteredAgents?, shown: (Setting) -> JsonElement?): Everyone {
            fun held(key: String) = view.setting(key)?.let { setting -> shown(setting)?.takeIf(setting::isKnown) }
            val overview = view.aiOverview
            val recipients = overview?.let(::usual).orEmpty().toMutableList()
            val unknown = mutableListOf<String>()
            if (overview == null) unknown += "your AI"
            if (view.setting(SCOPES) != null && held(SCOPES) == null) unknown += "AI for some projects"
            if (agents == null) unknown += "AI for some agents"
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
            recipients += DataRecipient("google", "Google", Kind.Google, "Use of its code scanner", Product.Google)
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

        /** Who really receives what an account is sent, by what runs it and never by its name: he may call a Codex account
         * "Claude". Null when this app can't tell, and for OpenCode and Pi, which pass it on to any company he set: such an
         * account is a recipient of its own. */
        private fun company(id: String, overview: AiOverview?): Product? =
            (overview?.runner(id) ?: Product.of(id))?.takeIf { it != Product.OpenCode && it != Product.Pi }

        /** The memory's AI, Ask Life's and the agents' usual one. */
        private fun usual(overview: AiOverview): List<DataRecipient> {
            val all = mutableListOf(
                DataRecipient(
                    AiOverview.MEMORY, company(AiOverview.MEMORY, overview)?.company ?: overview.memory.provider, Kind.Ai,
                    "New messages, notes, talks", overview.runner(AiOverview.MEMORY), buildsMemory = true,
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
            return all
        }

        /** The accounts of agents and projects set apart from his usual one. */
        private fun others(scopes: JsonElement?, agents: RegisteredAgents?): List<String> {
            val ofProjects = scopes?.parts.orEmpty().toSortedMap().values.mapNotNull { it.parts["selection"]?.parts?.get("instanceId")?.text }
            return (ofProjects + agents?.agents.orEmpty().filter { it.isWorking }.map { it.runtime }).filter { it.isNotEmpty() }.distinct()
        }

        /** How long an account keeps what it reads, by what runs it. */
        fun dataKept(recipient: DataRecipient, overview: AiOverview?): String =
            when (if (recipient.buildsMemory) overview?.memory?.engine else if (recipient.runsAgents) overview?.driver(recipient.id) else recipient.id) {
                // The memory runs only on hosts that keep no prompts (SECURITY.md, "What leaves the Mac").
                "openrouter", "allmodels" -> "None"
                "claude", "codex", "claudeAgent" -> "Set by your plan"
                else -> "Life can’t say"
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
