package com.ericedouard.life.answers

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** What a card is, for its look and what it may be answered with (`RequestForOwnerGroup`, `core/request-for-owner-group.ts`). */
@Serializable(with = RequestForOwnerGroup.Reader::class)
enum class RequestForOwnerGroup(override val wire: String) : WireWord {
    ENDING("ending"), NAME("name"), VOICE("voice"), FIX("fix"), AGENT_QUESTION("agent question"),
    CONTACTS_CARD("contacts card"), GUESSED_PERSON("guessed person"), SAME_PERSON("same person"),
    AT_ORGANIZATION("at organization"), YOUR_MOVE("your move"), UNKNOWN("unknown");

    object Reader : WireWordReader<RequestForOwnerGroup>("RequestForOwnerGroup", entries, UNKNOWN)
}

/** An answer's icon by its key (`ANSWER_ICONS`, `records/answer-icon.ts`); a key this app does not know draws nothing. */
@Serializable(with = AnswerIcon.Reader::class)
enum class AnswerIcon(override val wire: String) : WireWord {
    SEND("send"), DONE("done"), AGENT("agent"), START("start"), NO("no"), LATER("later"), DROP("drop"), OPEN("open"),
    PERSON("person"), PEOPLE("people"), ORGANIZATION("organization"), LINK("link"), HIDE("hide"), DATE("date"),
    PLACE("place"), ADD_TO_CALENDAR("add_to_calendar"), UNKNOWN("unknown");

    object Reader : WireWordReader<AnswerIcon>("AnswerIcon", entries, UNKNOWN)
}

/** A person or an organization Life has a ref for, as every read names them (`Party`, `memory/party.ts`). */
@Serializable data class Party(
    val ref: String,
    val name: String,
    val kind: Kind,
    val line: String? = null,
    val picture: Picture? = null,
) {
    @Serializable(with = Kind.Reader::class)
    enum class Kind(override val wire: String) : WireWord {
        PERSON("person"), ORGANIZATION("organization"), UNKNOWN("unknown");

        object Reader : WireWordReader<Kind>("Party.Kind", entries, UNKNOWN)
    }

    @Serializable data class Picture(val id: String)

    /** The owner himself, as every read names him. */
    val isOwner: Boolean get() = ref == "person:me"
}

/**
 * A card Life asks him, whole: what is shown, and what each answer does (`memory/owner-requests/requests-for-owner.ts`;
 * the iPhone's `RequestForOwner.swift`). Its rules are in `CardRules.kt`, its words in `CardWords.kt`.
 */
@Serializable data class RequestForOwner(
    val ref: String,
    /** Digest of what the card says and does: an acting answer names it, so he never answers words he did not see. */
    val cardVersion: String,
    /** The card's opaque id a push carries, never its `ref`. */
    val pushId: String? = null,
    val group: RequestForOwnerGroup,
    /** An agent's question or broken setup (`memory/asks/what-waits.ts`), never a step of his. */
    val isWaitingOnOwner: Boolean = false,
    val title: String,
    val question: String,
    val asker: String,
    /** The registered agent that asked; null for Life's own requests. */
    val agent: String? = null,
    val at: WireInstant? = null,
    /** When a Later or a Not yet brings it back, Life's choice. */
    val askAgainAt: WireInstant? = null,
    val deadline: WireInstant? = null,
    /** The option its asker goes on with past the deadline. */
    val onSilence: String? = null,
    /** Why it asks, in Markdown, with `life:` links (`lifeLinks`). */
    val context: String? = null,
    /** The goal of his step's matter, the one Hand over hands the agent. */
    val goal: String? = null,
    @Serializable(with = DraftReader::class) val draft: Draft? = null,
    val head: Head? = null,
    val replaces: String? = null,
    /** The closed card whose multi-message send stopped partway and produced this remainder card; null for most cards. */
    val remainderOf: String? = null,
    /** Private review/proof files bound to this request revision for inspection before deciding. */
    val reviewFiles: List<ReviewFile> = emptyList(),
    val isPlan: Boolean = false,
    val plan: List<PlanStep> = emptyList(),
    val gathered: Gathered? = null,
    /** The names a name check asks about, as they were said. */
    val about: List<String> = emptyList(),
    val said: Said? = null,
    /** An ending: what came since the open step. */
    val since: Said? = null,
    val onMatters: List<MatterRef> = emptyList(),
    val options: List<Option>,
    val clips: List<Clip>,
    val conversations: Int? = null,
    val likelyPeople: List<Party>,
    /** Who a guessed person may be instead, offered first; never who the card is about. */
    val suggestedPeople: List<Party> = emptyList(),
    val voiceGuesses: List<VoiceGuess> = emptyList(),
    val links: List<String>,
    val session: String? = null,
    val lifeLinks: List<LifeLink> = emptyList(),
    val matter: MatterRef? = null,
    val icon: String? = null,
    val subject: String? = null,
    val ridesOn: RidesOn? = null,
    val networkIdentity: NetworkIdentity? = null,
    val contactsCard: ContactsCard? = null,
    /** Who the draft goes to is Life's guess, asked beside it: while it stands, nothing sends. */
    val confirm: List<RequestForOwner> = emptyList(),
    val needs: List<Need> = emptyList(),
    val doneSeen: DoneSeen? = null,
    val doneSeenBy: DoneSeenBy? = null,
    /** His "Change something…" being answered: his words and where it stands. */
    val revision: Revision? = null,
    /** On the new card that answered his change: his words. */
    val revised: Revised? = null,
    val ask: String? = null,
    /** The option Life suggests. */
    val recommended: String? = null,
    /** What its notification plays; null: his choice for its kind. */
    val sound: String? = null,
    /** He may tick several and send them together with Done; its plain no stays one tap. */
    val multiSelect: Boolean = false,
    val replacedBy: String? = null,
    /** Its quick edits, a few words each: a tap asks for the draft redone. */
    val edits: List<String> = emptyList(),
    val changed: List<Change> = emptyList(),
    /** When he last wrote the draft's words himself. */
    val handEditedAt: String? = null,
    val bubblesByOwner: List<Int> = emptyList(),
    val laterUntil: WireInstant? = null,
    /** When its asker wants it sent: his Send schedules it. Null once past. */
    val sendAt: WireInstant? = null,
    /** He approved it: it goes then by itself, unless he cancels. */
    val scheduledFor: WireInstant? = null,
    /** The newest message that stopped a send of its draft: this version's Send goes after it. Null when none did, or once
     * the words are his own. */
    val blockedBy: BlockedBy? = null,
    /** His last Send of this card that did not go, while it still waits on him; never one that may have gone. */
    val notSent: NotSent? = null,
    val desktopSurface: DesktopSurface? = null,
    val computerHandoff: ComputerHandoff? = null,
    /** Stamped by Life for a plugin approval card (`wire/plugin-card.ts`); null for all other cards. */
    val plugin: PluginCard? = null,
    /** Stamped by Life on T3 runtime approval cards (`agentAccess: "ask"`), never by an agent tool. */
    val runtimeApproval: RuntimeApproval? = null,
    /** Set once the owner taps Continue task on a lapsed or withdrawn runtime approval card. */
    val continuedAt: String? = null,
    /** Optional bespoke visual shown in place of dense prose; malformed/oversized payloads decode as null. */
    @Serializable(with = LossyVisualReader::class) val visual: CardVisual? = null,
) {
    @Serializable data class PurchaseReport(val attempt: String, val outcome: String)

    /** Metadata stamped by Life on T3 runtime approval cards (`agentAccess: "ask"`). */
    @Serializable data class RuntimeApproval(
        val threadId: String,
        val requestId: String,
        val turnId: Int? = null,
        val requestKind: String? = null,
        val source: String,
        val assignmentId: String? = null,
        val matterId: String? = null,
    )

    @Serializable data class Option(
        val id: String,
        val label: String,
        val askAgainAt: WireInstant? = null,
        /** What picking it closes in Life, computed before the tap. */
        val closes: Closure? = null,
        /** Choosing it sends, pays, books, deletes or changes something. */
        val outgoing: Boolean = false,
        /** His pick of it alone writes the card's event into his calendar. */
        val adds: Boolean = false,
        /** His pick of it alone is his word that he did the step: Life looks for it done. */
        val looks: Boolean = false,
        /** The card's own sign-in form answers it once the site shows him signed in, never his tap alone. */
        val signsIn: Boolean = false,
        /** The card's own admin approval (`POST /admin/run`) answers it once macOS checks his password, never his tap alone. */
        val runsAdmin: Boolean = false,
        /** This phone checks it is him before the answer goes with `ownerVerified`. */
        val verifiesOwner: Boolean = false,
        /** This phone unlocks his computer before the answer goes with `ownerVerified`. */
        val unlocksHost: Boolean = false,
        /** Opens his computer's screen here and answers nothing. */
        val showsComputer: Boolean = false,
        /** Optional normalized screen bounds (`0..1`) to frame when opening `showsComputer`. */
        val computerFocus: ComputerFocus? = null,
        /** What his answer must carry besides the option. */
        val takes: Takes? = null,
        /** His pick of it alone is his word that the step or matter is done. */
        val ends: Ends? = null,
        /** The asker's plain no; on a card of several picks it answers alone. */
        val plainNo: Boolean = false,
        /** Server-decided proof-review mark, emitted on every option only on cards with `reviewFiles`.
         * Null on a card with `reviewFiles` (older computer) fails closed and counts as requiring proof. */
        val requiresProofReview: Boolean? = null,
        /** Only the draft goes: nothing is sent, the reply stays owed. */
        val discards: Boolean = false,
        val role: Role? = null,
        val icon: AnswerIcon? = null,
        val pays: Boolean = false,
        val purchaseReport: PurchaseReport? = null,
    ) {
        /** What its button says once Life has done it. */
        val doneLabel: String get() = if (outgoing) "Sent" else if (icon == AnswerIcon.DROP) "Dropped" else "Done"

        /** A put-off, by its role alone: the card's own Later stands for it. */
        val isPutOff: Boolean get() = role == Role.LATER || role == Role.PUT_OFF
        val isDiscard: Boolean get() = role == Role.DISCARD || discards

        /** Normalized screen rectangle (`0..1` fractions of the active display) to frame when opening `showsComputer`. */
        @Serializable
        data class ComputerFocus(
            val x: Double,
            val y: Double,
            val width: Double,
            val height: Double,
        ) {
            val isValid: Boolean
                get() = x.isFinite() && y.isFinite() && width.isFinite() && height.isFinite() &&
                    x >= 0.0 && y >= 0.0 && width > 0.0 && height > 0.0 &&
                    x + width <= 1.0 && y + height <= 1.0
        }

        @Serializable(with = Takes.Reader::class)
        enum class Takes(override val wire: String) : WireWord {
            PERSON("person"), NOTE("note"), PERSON_OR_NAME("person or name"), UNKNOWN("unknown");

            object Reader : WireWordReader<Takes>("Takes", entries, UNKNOWN)
        }

        @Serializable(with = Ends.Reader::class)
        enum class Ends(override val wire: String) : WireWord {
            STEP("step"), MATTER("matter"), UNKNOWN("unknown");

            object Reader : WireWordReader<Ends>("Ends", entries, UNKNOWN)
        }

        @Serializable(with = Role.Reader::class)
        enum class Role(override val wire: String) : WireWord {
            LATER("later"), START("start"), DECLINE("decline"), ORGANIZATION("organization"), SEND("send"),
            NO_REPLY("no-reply"), NOT_YET("not-yet"), PUT_OFF("put-off"), RUN_CHECK("run-check"),
            SHOW_ON_COMPUTER("show-on-computer"), DISCARD("discard"), UNKNOWN("unknown");

            object Reader : WireWordReader<Role>("Role", entries, UNKNOWN)
        }

        @Serializable data class Closure(
            val action: Action,
            val matter: Matter? = null,
            val matterOutcome: MatterOutcome,
            val remainingSteps: Int,
            val steps: List<Step>,
            val todoItems: List<TodoItem>,
        ) {
            @Serializable(with = Action.Reader::class)
            enum class Action(override val wire: String) : WireWord {
                DONE("done"), DROP("drop"), UNKNOWN("unknown");

                object Reader : WireWordReader<Action>("Closure.Action", entries, UNKNOWN)
            }

            @Serializable(with = MatterOutcome.Reader::class)
            enum class MatterOutcome(override val wire: String) : WireWord {
                CLOSES_MATTER("closes_matter"), KEEPS_MATTER_OPEN("keeps_matter_open"), NO_MATTER("no_matter"), UNKNOWN("unknown");

                object Reader : WireWordReader<MatterOutcome>("Closure.MatterOutcome", entries, UNKNOWN)
            }

            @Serializable data class Matter(val id: String, val name: String)
            @Serializable data class Step(val kind: String, val ref: String, val text: String)
            @Serializable data class TodoItem(val ref: String, val text: String)
        }
    }

    /** A draft card's chat as the card heads it. */
    @Serializable data class Head(val network: String, val name: String)

    /** A private review/proof file bound to this request revision (`RequestForOwner.ReviewFile`). */
    @Serializable data class ReviewFile(
        val index: Int = 0,
        val id: String = "",
        val name: String = "",
        val mime: String = "",
        val size: Long = 0,
        val sha256: String = "",
        val label: String? = null,
        val changed: Boolean? = null,
        val optionId: String? = null,
        val available: Boolean? = null,
    ) {
        val isAvailable: Boolean get() = available != false
        val isChanged: Boolean get() = changed == true
        val isPhoto: Boolean get() = mime.startsWith("image/")
        val isPDF: Boolean get() = mime == "application/pdf"
    }

    /** One step of a plan: who does it, its words, when, and where it happens. */
    @Serializable data class PlanStep(val text: String, val by: By, val `when`: String? = null, val channel: String? = null) {
        @Serializable(with = By.Reader::class)
        enum class By(override val wire: String) : WireWord {
            AGENT("agent"), OWNER("owner"), UNKNOWN("unknown");

            object Reader : WireWordReader<By>("PlanStep.By", entries, UNKNOWN)
        }

        /** The row as TalkBack reads it. */
        val spoken: String get() {
            val who = when (by) { By.OWNER -> "You: "; By.AGENT -> "The agent: "; By.UNKNOWN -> "" }
            return listOfNotNull(who + text, `when`, channel).joinToString(", ")
        }
    }

    @Serializable data class Gathered(val text: String)

    /** One line said: who, to whom, when (an instant, or a day), where, verbatim. */
    @Serializable data class Said(
        val at: String? = null,
        val timeZone: String? = null,
        val by: String? = null,
        val channel: String? = null,
        val text: String,
        val to: String? = null,
    )

    @Serializable data class MatterRef(val id: String, val name: String, val important: Boolean = false, val icon: String? = null)

    /** A voice's clip, with its words as the voice server times them. */
    @Serializable data class Clip(
        val at: WireInstant? = null,
        val timeZone: String? = null,
        val until: WireInstant? = null,
        val text: String,
        val audio: Audio? = null,
        val words: List<List<Long>>? = null,
        val conversation: String? = null,
        val before: Before? = null,
        /** Recording + speaker label key (`<jobId> <speakerLabel>`) for excluding outlier clips on a mixed voice card. */
        val voiceKey: String? = null,
    ) {
        @Serializable data class Audio(val jobId: String, val start: Double, val end: Double)
        @Serializable data class Before(val by: String? = null, val text: String)

        /** Whether one of `voices` (their keys) says this clip. */
        fun isOf(voices: Collection<String>): Boolean = voiceKey != null && voiceKey in voices
    }

    @Serializable data class VoiceGuess(val person: Party, val why: String? = null)

    /** A `life:` link of `context`: the ref `fetch` opens, and what it names. */
    @Serializable data class LifeLink(val ref: String, val kind: Kind) {
        @Serializable(with = Kind.Reader::class)
        enum class Kind(override val wire: String) : WireWord {
            APPOINTMENT("appointment"), ASK("ask"), CHAT("chat"), CONVERSATION("conversation"),
            REQUEST_FOR_OWNER("requestForOwner"), EPISODE("episode"), FILE("file"), INSTRUCTION("instruction"),
            MATTER("matter"), MESSAGE("message"), OBSERVATION("observation"), PAYMENTS("payments"), PERSON("person"),
            SLIP("slip"), TURN("turn"), UNIT("unit"), VISUAL("visual"), UNKNOWN("unknown");

            object Reader : WireWordReader<Kind>("LifeLink.Kind", entries, UNKNOWN)
        }
    }

    @Serializable data class RidesOn(
        val observations: Int, val matters: Int, val pages: Int, val matterIds: List<String> = emptyList(),
    )

    /** Who a person check is about, or the chat a draft goes into, as its network shows it. */
    @Serializable(with = NetworkIdentity.Reader::class)
    data class NetworkIdentity(
        val network: String? = null,
        val handle: String? = null,
        val shownName: String? = null,
        val chat: String? = null,
        val newest: Newest? = null,
        val openUrl: String? = null,
        val party: Party? = null,
        /** Life only guesses who `party` is, whether or not that guess is asked beside the draft (`confirm`); null otherwise. */
        val isPartyGuessed: Boolean? = null,
    ) {
        @Serializable data class Newest(val at: WireInstant? = null, val by: String? = null, val text: String? = null)

        object Reader : FieldByFieldReader<NetworkIdentity>("NetworkIdentity", {
            val isPartyGuessed = it["isPartyGuessed"]?.takeIf { raw -> raw !is JsonNull }?.let { raw ->
                if (raw is JsonPrimitive && !raw.isString) raw.booleanOrNull ?: true else true
            }
            NetworkIdentity(
                it.orNull("network"), it.orNull("handle"), it.orNull("shownName"), it.orNull("chat"), it.orNull("newest"),
                it.orNull("openUrl"), it.orNull("party"), isPartyGuessed,
            )
        })
    }

    @Serializable data class ContactsCard(val name: String, val handles: List<String>)

    /** Life's outcome on a step it sees done itself: never his answer. */
    @Serializable data class DoneSeen(val state: State, val line: String? = null) {
        @Serializable(with = State.Reader::class)
        enum class State(override val wire: String) : WireWord {
            LOOKING("looking"), SEEN("seen"), MAYBE("maybe"), NOT_FOUND("not_found"), UNKNOWN("unknown");

            object Reader : WireWordReader<State>("DoneSeen.State", entries, UNKNOWN)
        }
    }

    /** How Life sees the step done: in his accounts, on his computer, or by his word alone. */
    @Serializable(with = DoneSeenBy.Reader::class)
    enum class DoneSeenBy(override val wire: String) : WireWord {
        ACCESS("access"), PAYMENT("payment"), TAP("tap"), UNKNOWN("unknown");

        object Reader : WireWordReader<DoneSeenBy>("DoneSeenBy", entries, UNKNOWN)
    }

    @Serializable data class Revision(val at: String, val words: String, val state: State) {
        @Serializable(with = State.Reader::class)
        enum class State(override val wire: String) : WireWord {
            REDOING("redoing"), NOT_CHANGED("not_changed"), UNKNOWN("unknown");

            object Reader : WireWordReader<State>("Revision.State", entries, UNKNOWN)
        }
    }

    @Serializable data class Revised(val at: String, val words: String)

    @Serializable data class BlockedBy(val at: String, val by: String, val text: String)

    @Serializable data class NotSent(
        val at: String,
        /** Whether the same Send could work now. */
        val canRetry: Boolean,
        val reason: String,
        /** Someone wrote before it went: the card says who (`blockedBy`). */
        val wrote: BlockedBy? = null,
        /** Google refused this account, the draft's own sender: the one to sign in to again. */
        val googleAddress: String? = null,
        /** macOS won't let Life use this app, the one the draft goes through: the one to allow. */
        val automationTarget: AnswerResult.AutomationTarget? = null,
    ) {
        val line: String get() = reason.trim().let { if (it.isEmpty()) "Not sent" else "Not sent: $it" }
    }

    /** What changed on a card that replaces another (`CHANGES`, `memory/owner-requests/request-submission.ts`). */
    @Serializable(with = Change.Reader::class)
    enum class Change(override val wire: String) : WireWord {
        DEADLINE("deadline"), CONDITION("condition"), OPTION("option"), MESSAGE("message"), EDIT_TAP("edit:tap"),
        EDIT_WORDS("edit:words"), EDIT_HAND("edit:hand"), UNKNOWN("unknown");

        object Reader : WireWordReader<Change>("Change", entries, UNKNOWN)
    }

    /** Where Life shows a step handed to his computer. */
    @Serializable(with = DesktopSurface.Reader::class)
    enum class DesktopSurface(override val wire: String) : WireWord {
        MENU_BAR("menu-bar"), TRAY("tray"), UNKNOWN("unknown");

        object Reader : WireWordReader<DesktopSurface>("DesktopSurface", entries, UNKNOWN)
    }

    /** A step handed from this phone to Life on his computer ("Show on my computer"). */
    @Serializable data class ComputerHandoff(
        val id: String,
        val title: String,
        val state: State,
        val requestedAt: WireInstant,
        val acknowledgedAt: WireInstant? = null,
        val nextStep: String? = null,
    ) {
        @Serializable(with = State.Reader::class)
        enum class State(override val wire: String) : WireWord {
            PENDING("pending"), SHOWN("shown"), UNKNOWN("unknown");

            object Reader : WireWordReader<State>("ComputerHandoff.State", entries, UNKNOWN)
        }
    }

    /** What a plugin's approval card shows of it (`wire/plugin-card.ts`). */
    @Serializable data class PluginCard(
        val id: String,
        val name: String,
        val description: String? = null,
        @Serializable(with = Appearance.Reader::class) val appearance: Appearance? = null,
        val asks: Asks = Asks.UNKNOWN,
        val facts: List<Fact> = emptyList(),
    ) {
        /** To add a new plugin, or to turn one on again. */
        @Serializable(with = Asks.Reader::class)
        enum class Asks(override val wire: String) : WireWord {
            ADD("add"), TURN_ON("turnOn"), UNKNOWN("unknown");

            object Reader : WireWordReader<Asks>("PluginCard.Asks", entries, UNKNOWN)
        }

        /** What came of his answer; null for an option or an ask this app doesn't know. */
        fun outcomeOf(options: List<String>): String? {
            val isAllowed = "allow" in options
            if (!isAllowed && "deny" !in options) return null
            return when (asks) {
                Asks.ADD -> if (isAllowed) "Added" else "Not added"
                Asks.TURN_ON -> if (isAllowed) "Turned on" else "Kept off"
                Asks.UNKNOWN -> null
            }
        }

        @Serializable data class Fact(
            val icon: Icon = Icon.UNKNOWN,
            val title: String,
            val detail: String? = null,
        ) {
            @Serializable(with = Icon.Reader::class)
            enum class Icon(override val wire: String) : WireWord {
                CHAT("chat"), COMPUTER("computer"), MEMORY("memory"),
                MONEY("money"), NETWORK("network"), TOOL("tool"), UNKNOWN("unknown");

                object Reader : WireWordReader<Icon>("PluginCard.Fact.Icon", entries, UNKNOWN)
            }
        }

        /** Optional visual metadata (`IntegrationAppearanceSchema`); malformed values decode as null rather than failing the card. */
        data class Appearance(
            val symbol: String? = null,
            val accentLightArgb: Long? = null,
            val accentDarkArgb: Long? = null,
        ) {
            fun resolveArgb(isDark: Boolean): Long? = if (isDark) accentDarkArgb else accentLightArgb

            object Reader : KSerializer<Appearance?> {
                override val descriptor: SerialDescriptor = buildClassSerialDescriptor("life.PluginCard.Appearance")

                override fun deserialize(decoder: Decoder): Appearance? {
                    val o = (decoder as? JsonDecoder)?.decodeJsonElement() as? JsonObject ?: return null
                    val symbol = (o["symbol"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.ifEmpty { null }
                    val (light, dark) = when (val raw = o["accent"]) {
                        is JsonPrimitive -> if (raw.isString) parseHexArgb(raw.content).let { it to it } else null to null
                        is JsonObject -> {
                            val l = (raw["light"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.let(::parseHexArgb)
                            val d = (raw["dark"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.let(::parseHexArgb)
                            if (l != null && d != null) l to d else null to null
                        }
                        else -> null to null
                    }
                    return Appearance(symbol = symbol, accentLightArgb = light, accentDarkArgb = dark)
                }

                override fun serialize(encoder: Encoder, value: Appearance?) {
                    throw SerializationException("Read from Life, never written.")
                }

                private fun parseHexArgb(raw: String): Long? {
                    val digits = raw.trim().removePrefix("#")
                    if (digits.length != 6 || digits.any { it !in '0'..'9' && it !in 'a'..'f' && it !in 'A'..'F' }) return null
                    return 0xFF000000L or digits.toLong(16)
                }
            }
        }
    }

    /** A card's optional visual body (`visual`, matching `LifeBlock.Visual` without creating a package cycle). */
    data class CardVisual(
        val html: String,
        val fallback: String,
        val title: String? = null,
        val refs: List<String> = emptyList(),
        val digest: String? = null,
    )

    object LossyVisualReader : KSerializer<CardVisual?> {
        private const val MAX_HTML_BYTES = 64_000
        private const val MAX_FALLBACK_BYTES = 1_000
        private const val MAX_TITLE = 120
        private const val MAX_REFS = 20

        override val descriptor: SerialDescriptor = buildClassSerialDescriptor("life.CardVisual")

        override fun deserialize(decoder: Decoder): CardVisual? {
            val element = (decoder as? JsonDecoder)?.decodeJsonElement() ?: return null
            val o = element as? JsonObject ?: return null
            val html = (o["html"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
                ?.takeIf { it.isNotEmpty() && it.encodeToByteArray().size <= MAX_HTML_BYTES } ?: return null
            val fallback = (o["fallback"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
                ?.takeIf { it.isNotEmpty() && it.encodeToByteArray().size <= MAX_FALLBACK_BYTES } ?: return null
            val title = (o["title"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()?.ifEmpty { null }
                ?.also { if (it.length > MAX_TITLE) return null }
            val refs = if ("refs" in o) {
                val arr = o["refs"] as? JsonArray ?: return null
                val parsed = arr.mapNotNull {
                    (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content?.removePrefix("life:")?.takeIf(String::isNotEmpty)
                }
                parsed.takeIf { it.size == arr.size && it.size <= MAX_REFS } ?: return null
            } else emptyList()
            // Explicit blank or non-string digest stays non-null ("") so SealedDigest fails closed to fallback.
            val digest = o["digest"]?.takeIf { it !is JsonNull }?.let {
                (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content?.trim().orEmpty()
            }
            return CardVisual(html, fallback, title, refs, digest)
        }

        override fun serialize(encoder: Encoder, value: CardVisual?) {
            throw SerializationException("Read from Life, never written.")
        }
    }
}
