package com.ericedouard.life.ui

import androidx.compose.runtime.staticCompositionLocalOf
import com.ericedouard.life.connector.LifeAPI
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** The numbers of the served design catalog this app draws. */
enum class DesignBasic(val key: String) {
    AnswerSize("answer.body.size"),
    AnswerWeight("answer.body.weight"),
    AnswerLineSpacing("answer.body.lineSpacing"),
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
        /** Every basic Life has, by its name, in its order. */
        val definitions: Map<String, BasicDefinition> by lazy {
            val shared = checkNotNull(Design::class.java.getResourceAsStream("/design-basics.json")) { "design-basics.json is not in the app" }
            LifeAPI.json.decodeFromString(shared.bufferedReader().use { it.readText() })
        }

        val builtIn = Design(emptyMap())

        /** Null when a basic this app draws is missing or out of its bounds: the look stays as it was. */
        fun of(text: String): Design? = runCatching {
            val basics = LifeAPI.json.parseToJsonElement(text).jsonObject.getValue("basics").jsonObject.mapValues { it.value.jsonPrimitive.content }
            for (basic in DesignBasic.entries) {
                val bounds = definitions.getValue(basic.key)
                require(basics.getValue(basic.key).toFloat() in bounds.min!!..bounds.max!!)
            }
            Design(basics)
        }.getOrNull()
    }
}

val LocalDesign = staticCompositionLocalOf { Design.builtIn }
