package com.ericedouard.life.ui

import androidx.compose.runtime.staticCompositionLocalOf
import com.ericedouard.life.connector.LifeAPI
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** The basics of the served design catalog this app draws; names, defaults and bounds are the shared `design-basics.json`'s. */
enum class DesignBasic(val key: String, val default: Float, val min: Float, val max: Float) {
    AnswerSize("answer.body.size", 17f, 11f, 96f),
    AnswerLineSpacing("answer.body.lineSpacing", 9f, 0f, 32f),
    OwnerSize("owner.message.size", 17f, 11f, 96f),
    OwnerLineSpacing("owner.message.lineSpacing", 9f, 0f, 32f),
    OwnerHorizontalPadding("owner.horizontalPadding", 18f, 0f, 96f),
    OwnerVerticalPadding("owner.verticalPadding", 14f, 0f, 96f),
    OwnerInset("owner.inset", 48f, 0f, 96f),
    SpeakerGap("thread.speakerGap", 28f, 0f, 96f),
    TurnGap("thread.turnGap", 20f, 0f, 96f),
    Gutter("thread.gutter", 16f, 0f, 96f),
}

/** The thread's look as he set it, without an app update. */
class Design private constructor(private val values: Map<DesignBasic, Float>) {
    operator fun get(basic: DesignBasic): Float = values.getValue(basic)

    companion object {
        val builtIn = Design(DesignBasic.entries.associateWith { it.default })

        /** Null when a basic this app draws is missing or out of its bounds: the look stays as it was. */
        fun of(text: String): Design? = runCatching {
            val basics: JsonObject = LifeAPI.json.parseToJsonElement(text).jsonObject.getValue("basics").jsonObject
            Design(DesignBasic.entries.associateWith { basic ->
                basics.getValue(basic.key).jsonPrimitive.content.toFloat().also { require(it in basic.min..basic.max) }
            })
        }.getOrNull()
    }
}

val LocalDesign = staticCompositionLocalOf { Design.builtIn }
