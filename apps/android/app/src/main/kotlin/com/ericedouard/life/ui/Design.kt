package com.ericedouard.life.ui

import androidx.compose.runtime.staticCompositionLocalOf
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** The numbers of the served design catalog this app draws. */
enum class DesignBasic(val key: String) {
    AnswerSize("answer.body.size"),
    AnswerWeight("answer.body.weight"),
    AnswerLineSpacing("answer.body.lineSpacing"),
    StrongSize("answer.strong.size"),
    StrongWeight("answer.strong.weight"),
    CodeSize("answer.code.size"),
    CodeWeight("answer.code.weight"),
    CodeLineSpacing("answer.code.lineSpacing"),
    CaptionSize("thread.caption.size"),
    CaptionWeight("thread.caption.weight"),
    CaptionLineSpacing("thread.caption.lineSpacing"),
    Heading1Size("greeting.size"),
    Heading1Weight("greeting.weight"),
    Heading1LineSpacing("greeting.lineSpacing"),
    Heading2Size("answer.heading2.size"),
    Heading2Weight("answer.heading2.weight"),
    Heading2LineSpacing("answer.heading2.lineSpacing"),
    Heading3Size("answer.heading3.size"),
    Heading3Weight("answer.heading3.weight"),
    Heading3LineSpacing("answer.heading3.lineSpacing"),
    ParagraphGap("answer.paragraphGap"),
    HeadingBefore("answer.headingBefore"),
    HeadingAfter("answer.headingAfter"),
    ListItemGap("answer.listItemGap"),
    ListMarkerGap("answer.listMarkerGap"),
    OwnerSize("owner.message.size"),
    OwnerWeight("owner.message.weight"),
    OwnerLineSpacing("owner.message.lineSpacing"),
    OwnerHorizontalPadding("owner.horizontalPadding"),
    OwnerVerticalPadding("owner.verticalPadding"),
    OwnerInset("owner.inset"),
    SpeakerGap("thread.speakerGap"),
    TurnGap("thread.turnGap"),
    Gutter("thread.gutter"),
}

/** One basic as `design-basics.json`, shared with the server and the iPhone, defines it: a number in bounds or one of
 * `choices`. */
@Serializable data class BasicDefinition(
    val description: String, val default: String, val min: Float? = null, val max: Float? = null, val choices: List<String>? = null,
)

/** The thread's look as he set it, without an app update: every basic, the ones only the iPhone draws included. */
class Design private constructor(private val values: Map<String, String>) {
    operator fun get(basic: DesignBasic): Float = value(basic.key).toFloat()

    fun value(name: String): String = values[name] ?: definitions.getValue(name).default

    /** With `picks` over it, before Life has them. */
    fun with(picks: Map<String, String>) = Design(values + picks)

    companion object {
        private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }

        /** Every basic Life has, by its name, in its order. */
        val definitions: Map<String, BasicDefinition> by lazy {
            val shared = checkNotNull(Design::class.java.getResourceAsStream("/design-basics.json")) { "design-basics.json is not in the app" }
            json.decodeFromString(shared.bufferedReader().use { it.readText() })
        }

        val builtIn = Design(emptyMap())

        /** Null when a basic this app draws is missing or out of its bounds: the look stays as it was. */
        fun of(text: String): Design? = runCatching {
            val basics = json.parseToJsonElement(text).jsonObject.getValue("basics").jsonObject.mapValues { it.value.jsonPrimitive.content }
            for (basic in DesignBasic.entries) {
                val bounds = definitions.getValue(basic.key)
                require(basics.getValue(basic.key).toFloat() in bounds.min!!..bounds.max!!)
            }
            Design(basics)
        }.getOrNull()
    }
}

val LocalDesign = staticCompositionLocalOf { Design.builtIn }
