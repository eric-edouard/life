package com.ericedouard.life.answers

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.decodeFromJsonElement
import java.net.URI
import java.net.URISyntaxException
import java.util.Locale

/**
 * What he needs in hand to do the step (a card's `needs`): one typed fact, drawn as rows with their one press. A field
 * in a shape this app does not know is null, and a kind it does not know is its `line` alone, always sent.
 */
@Serializable(with = Need.Reader::class)
data class Need(
    val kind: Kind,
    val line: String,
    val bank: String? = null,
    val number: String? = null,
    val holder: String? = null,
    val scheme: Scheme? = null,
    val value: Double? = null,
    val currency: String? = null,
    val label: String? = null,
    val text: String? = null,
    val url: String? = null,
    val vendor: String? = null,
    val place: String? = null,
    /** An event's reminders, in minutes before it starts. */
    val reminders: List<Int>? = null,
    /** No calendar is set for it to go in (`event`). An older Life sends nothing. */
    val missingCalendar: Boolean? = null,
    val name: String? = null,
    /** Life said this text should not be copied: only an explicit false. */
    val copy: Boolean? = null,
    val role: String? = null,
    /** A code's own text, and where the payee sent it. */
    val payload: String? = null,
    val source: String? = null,
    val account: String? = null,
    /** The site a browser turn is on (`browser`). */
    val site: String? = null,
    /** Whether a `browser` need is an inline CAPTCHA (`captcha`) or a full-screen page (`page`). */
    val mode: BrowserMode? = null,
    /** A handed-over page's own address, when it opens as well with no cookies of Life's (`browser`, `page` only). */
    val checkoutUrl: String? = null,
    /** When true, a handed-over `page` without `checkoutUrl` can open in Life's clean in-app checkout (`browser`, `page` only). */
    val inAppCheckout: Boolean? = null,
    /** When true, signing in lets the worker act on the site, not only read it (`signin`). */
    val interactive: Boolean? = null,
    /** What a payment code asks, in Life's words, and whether that is another amount than the card's. */
    val asks: String? = null,
    val asksOther: Boolean? = null,
    /** The message holding the code, as `fetch` opens it. */
    val ref: String? = null,
    val googleMapsUrl: String? = null,
    val appleMapsUrl: String? = null,
    val boltUrl: String? = null,
    val steps: List<AccessStep>? = null,
    /** An admin command as Life wrote it, quoted, the computer it runs on, what it affects, and mutable files it uses. */
    val commandLine: String? = null,
    val computer: String? = null,
    val affects: String? = null,
    val uses: List<Use>? = null,
    val purchase: Purchase? = null,
) {
    @Serializable(with = Kind.Reader::class)
    enum class Kind(override val wire: String) : WireWord {
        ACCESS("access"), ACCOUNT("account"), AMOUNT("amount"), SIGNIN("signin"), APP("app"), CALL("call"), BROWSER("browser"),
        EVENT("event"),
        LINK("link"), PLACE("place"), TEXT("text"), QR("qr"),
        /** A command to run as administrator on his Mac (C5, Vault plan section 4). */
        ADMIN("admin"), PURCHASE("purchase"), UNKNOWN("unknown");

        object Reader : WireWordReader<Kind>("Need.Kind", entries, UNKNOWN)
    }

    @Serializable(with = BrowserMode.Reader::class)
    enum class BrowserMode(override val wire: String) : WireWord {
        CAPTCHA("captcha"), PAGE("page"), UNKNOWN("unknown");

        object Reader : WireWordReader<BrowserMode>("Need.BrowserMode", entries, UNKNOWN)
    }

    /** How an account is paid: his bank app is picked by it. */
    @Serializable(with = Scheme.Reader::class)
    enum class Scheme(override val wire: String) : WireWord {
        TH_ACCOUNT("th_account"), PROMPTPAY("promptpay"), IBAN("iban"), SWIFT("swift"), OTHER("other"), UNKNOWN("unknown");

        object Reader : WireWordReader<Scheme>("Need.Scheme", entries, UNKNOWN)
    }

    /** An access card's step, as Life read it on his computer. */
    @Serializable data class AccessStep(val text: String, val check: String, val freeGb: Double? = null, val status: String? = null)

    /** A file or folder an admin command uses that other programs can change. */
    @Serializable data class Use(val path: String)

    object Reader : FieldByFieldReader<Need>("Need", { o ->
        Need(
            purchase = if (o.orNull<String>("kind") == "purchase") runCatching { wireJson.decodeFromJsonElement<Purchase>(o) }.getOrNull() else null,
            kind = o.orNull("kind") ?: Kind.UNKNOWN,
            line = requireNotNull(o.orNull("line")) { "A need without its line." },
            bank = o.orNull("bank"), number = o.orNull("number"), holder = o.orNull("holder"), scheme = o.orNull("scheme"),
            value = o.orNull("value"), currency = o.orNull("currency"), label = o.orNull("label"), text = o.orNull("text"),
            url = o.orNull("url"), vendor = o.orNull("vendor"), place = o.orNull("place"), reminders = o.orNull("reminders"),
            missingCalendar = o.orNull("missingCalendar"),
            name = o.orNull("name"), copy = o.orNull("copy"), role = o.orNull("role"), payload = o.orNull("payload"),
            source = o.orNull("source"), account = o.orNull("account"), site = o.orNull("site"), mode = o.orNull("mode"), checkoutUrl = o.orNull("checkoutUrl"), inAppCheckout = o.orNull("inAppCheckout"), interactive = o.orNull("interactive"), asks = o.orNull("asks"), asksOther = o.orNull("asksOther"),
            ref = o.orNull("ref"), googleMapsUrl = o.orNull("googleMapsUrl"), appleMapsUrl = o.orNull("appleMapsUrl"),
            boltUrl = o.orNull("boltUrl"), steps = o.orNull("steps"),
            commandLine = o.orNull("commandLine"), computer = o.orNull("computer"),
            affects = o.orNull("affects"), uses = o.orNull("uses"),
        )
    })

    /** The rows the card draws; a need whose fields say nothing drawable is its line. */
    val rows: List<NeedRow> get() = fieldRows.ifEmpty { listOf(NeedRow(NeedRow.Glyph.NOTE, line)) }

    private val fieldRows: List<NeedRow>
        get() = when (kind) {
            Kind.ACCOUNT -> listOfNotNull(
                bank?.let { NeedRow(NeedRow.Glyph.BANK, it) },
                number?.let { shown ->
                    val digits = shown.filter { !it.isWhitespace() && it != '-' }
                    NeedRow(NeedRow.Glyph.CARD, shown, isFigure = true, action = NeedRow.Action.Copy(digits, "Copy the account number"))
                },
                // His to check against the bank app's name, never to paste.
                holder?.let { NeedRow(NeedRow.Glyph.PERSON, it) },
            )
            Kind.AMOUNT -> listOfNotNull(value?.let {
                NeedRow(NeedRow.Glyph.AMOUNT, line, isFigure = true, action = NeedRow.Action.Copy(plain(it), "Copy the amount"))
            })
            Kind.LINK -> listOfNotNull(url?.let { link ->
                httpsHost(link)?.let { NeedRow(NeedRow.Glyph.LINK, vendor ?: line, detail = it, action = NeedRow.Action.Open(link, "Open $it")) }
            })
            Kind.APP -> listOfNotNull(name?.let { app ->
                val host = url?.let(::httpsHost)
                NeedRow(NeedRow.Glyph.LINK, app, detail = host, action = host?.let { NeedRow.Action.Open(url, "Open $it") })
            })
            Kind.EVENT -> listOfNotNull(
                NeedRow(NeedRow.Glyph.NOTE, line),
                place?.let { NeedRow(NeedRow.Glyph.NOTE, it) },
                reminders?.let { NeedRow(NeedRow.Glyph.NOTE, "Reminders: " + it.joinToString(transform = ::beforeWords)) },
            )
            Kind.TEXT -> listOfNotNull(text?.let {
                NeedRow(NeedRow.Glyph.NOTE, line, action = if (copy == false) null else NeedRow.Action.Copy(it, "Copy ${label ?: "it"}"))
            })
            Kind.PLACE -> listOf(NeedRow(NeedRow.Glyph.NOTE, line)) +
                listOf("Google Maps" to googleMapsUrl, "Apple Maps" to appleMapsUrl, "Bolt" to boltUrl).mapNotNull { (app, link) ->
                    link?.takeIf { httpsHost(it) != null }
                        ?.let { NeedRow(NeedRow.Glyph.LINK, app, action = NeedRow.Action.Open(it, "Open in $app")) }
                }
            Kind.SIGNIN -> listOfNotNull(
                signInSite?.let { NeedRow(NeedRow.Glyph.LINK, it) }, account?.let { NeedRow(NeedRow.Glyph.PERSON, it) },
            )
            // A browser turn is its own inline step (`captchaSite`) or full-screen flow (`browserPageSite`).
            // A call and a code are drawn as their own box; one this phone won't dial or draw is its line.
            Kind.ACCESS, Kind.ADMIN, Kind.PURCHASE, Kind.BROWSER, Kind.CALL, Kind.QR, Kind.UNKNOWN -> emptyList()
        }

    /** A call one tap makes. The phone checks the number itself, a full international one or nothing, and builds what it
     * dials from it: never an address from the wire. */
    val call: Call? get() {
        val dialled = number?.takeIf { kind == Kind.CALL && INTERNATIONAL.matches(it) } ?: return null
        // Life's grouping of it, only while it is the very number dialled.
        val grouped = line.substringAfterLast(", ")
        return Call(
            name = name?.wordsOrNull() ?: return null, number = if (grouped.replace(" ", "") == dialled) grouped else dialled,
            role = role?.wordsOrNull(), source = source?.wordsOrNull() ?: return null, url = "tel:$dialled",
        )
    }

    /** The one command he approves (`admin`), when Life sent the whole of it. */
    val adminCommand: AdminCommand? get() {
        val cmd = commandLine?.wordsOrNull()?.takeIf { kind == Kind.ADMIN } ?: return null
        return AdminCommand(
            commandLine = cmd,
            computer = computer?.wordsOrNull() ?: "your computer",
            affects = affects?.wordsOrNull(),
            uses = uses.orEmpty().map { it.path },
        )
    }

    /** A sign-in's site as he reads it: its host and own port, https only. In small letters, as a capital i passes for an l. */
    val signInSite: String? get() {
        val site = url?.takeIf { kind == Kind.SIGNIN && httpsHost(it) != null }?.let(::uriOf) ?: return null
        val host = site.host.lowercase()
        return if (site.port == -1) host else "$host:${site.port}"
    }

    /** The site whose CAPTCHA he solves on the card (`browser`, `mode: "captcha"`). */
    val captchaSite: String? get() = site?.wordsOrNull()?.takeIf { kind == Kind.BROWSER && mode == BrowserMode.CAPTCHA }

    /** The site handed over full-screen (`browser`, `mode: "page"`), such as checkout or a bank check. */
    val browserPageSite: String? get() = site?.wordsOrNull()?.takeIf { kind == Kind.BROWSER && mode == BrowserMode.PAGE }

    /** The handed-over page's address for his own browser, https alone. */
    val browserCheckoutUrl: String? get() = checkoutUrl?.takeIf { browserPageSite != null && httpsHost(it) != null }

    /** The account a sign-in's form starts with; he may change it. */
    val signInAccount: String? get() = account.takeIf { kind == Kind.SIGNIN }

    /** A text need's code (a sign-in PIN on a fix card). */
    val code: NeedPart.Code? get() = text?.wordsOrNull()?.takeIf { kind == Kind.TEXT }?.let { NeedPart.Code(it, label?.wordsOrNull(), copy != false) }

    private companion object {
        val INTERNATIONAL = Regex("\\+[1-9][0-9]{6,14}")

        fun beforeWords(minutes: Int): String = when {
            minutes == 0 -> "at the start"
            minutes % 1440 == 0 -> "${minutes / 1440} day${if (minutes == 1440) "" else "s"} before"
            minutes % 60 == 0 -> "${minutes / 60} h before"
            else -> "$minutes min before"
        }

        /** An amount as a bank app takes it: digits and a point. */
        fun plain(value: Double): String =
            if (value % 1.0 == 0.0) value.toLong().toString() else String.format(Locale.ROOT, "%.2f", value)
    }
}

/** A command Life runs as administrator on his yes, as its box draws it (`Need.adminCommand`). */
data class AdminCommand(
    val commandLine: String,
    val computer: String,
    /** The asker's words, never Life's. */
    val affects: String? = null,
    val uses: List<String> = emptyList(),
)

/** A phone call only he can make, as its box draws it. */
data class Call(val name: String, val number: String, val role: String?, val source: String, val url: String)

/** One row of a need: a glyph, the fact, and at most one press. */
data class NeedRow(
    val glyph: Glyph, val text: String, val detail: String? = null,
    /** A number a thumb looks for: tabular, one step stronger. */
    val isFigure: Boolean = false,
    val action: Action? = null,
) {
    enum class Glyph { BANK, CARD, PERSON, AMOUNT, LINK, NOTE }

    sealed interface Action {
        data class Copy(val text: String, val label: String) : Action
        /** A page opened by his own tap only. */
        data class Open(val url: String, val label: String) : Action
    }
}

internal fun uriOf(link: String): URI? = try { URI(link) } catch (_: URISyntaxException) { null }

/** The host of a secure web page; null for anything else: another scheme would open that app with no warning, and
 * plain http can be changed on the way. */
internal fun httpsHost(link: String): String? =
    uriOf(link)?.takeIf { it.scheme.equals("https", ignoreCase = true) }?.host

/** Which site a link goes to: its own host, never text elsewhere in it. */
object LinkHost {
    /** Whether `link` is on `entry`: a host (or one under it), or a host with a path that begins the link's. */
    fun matches(link: String, entry: String): Boolean {
        val uri = uriOf(link)?.takeIf { it.scheme?.lowercase() in setOf("https", "http") } ?: return false
        val host = uri.host?.lowercase() ?: return false
        val (name, under) = entry.substringBefore("/") to entry.substringAfter("/", "")
        if (host != name && !host.endsWith(".$name")) return false
        val path = uri.path.orEmpty().lowercase()
        return under.isEmpty() || path == "/$under" || path.startsWith("/$under/")
    }
}
