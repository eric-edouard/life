package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Test

/** A drawing of the agent's own, in the phone's own WebView. */
class VisualPictures : Pictures() {
    /** Rules for bare `div` and `body` are for the card's rows: Life's shell still stacks what is in it. */
    @Test fun rulesForBareElements() = drawn(
        "visual-bare-elements", "A heading, two full-width previews one above the other, then a line. Nothing side by side but the two names in each preview.",
        """<style>body{display:flex;color-scheme:light dark}
            section{background:#303033;color:white;border-radius:12px;overflow:hidden;text-align:center;padding:12px;margin:9px 0 16px}
            div{display:flex;align-items:center;justify-content:space-evenly}span{width:98px}</style>
            <strong>Two looks for the window</strong>
            <section>Night<div><span>Harbour</span><span>Garden</span></div></section>
            <section>Day<div><span>Harbour</span><span>Garden</span></div></section>
            <p>The left one opens on its own.</p>""",
        "Two looks for the window", "Night", "Day", "The left one opens",
    )

    @Test fun overlapOnPurpose() = drawn(
        "visual-overlap", "A price tag over the first bars, on purpose, then two tiles side by side.",
        """<style>.trip .bars{position:relative;display:flex;align-items:end;gap:8px;height:120px}
            .trip .bars i{flex:1;background:var(--ai);border-radius:8px}
            .trip .tag{position:absolute;left:12px;top:12px;background:var(--ok);color:var(--on)}</style>
            <section class="trip stack"><h2>Three nights compared</h2>
            <div class="bars"><i style="height:40%"></i><i style="height:90%"></i><i style="height:60%"></i><span class="tag pill num">1,240 kr</span></div>
            <div class="grid-2"><div class="tile">Quiet harbour</div><div class="tile">Old town</div></div></section>""",
        "Three nights compared", "1,240 kr", "Quiet harbour",
    )

    /** `below`: words in the drawing alone, each lower than the one before. */
    private fun drawn(name: String, shows: String, html: String, vararg below: String) =
        picture(name, "Life", shows, Light, Dark, LargeText, life = {
            val visual = buildJsonObject {
                put("html", html)
                put("fallback", "The drawing could not be shown.")
            }
            MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread(listOf(MadeUpDay.turn(1, "09:30", "Which one?", "```life:visual\n$visual\n```")))))
        }) {
            see(below.first())
            val heights = below.map(::heightOf)
            check(heights == heights.sorted().distinct()) { "${below.toList()} are not one below the other: $heights" }
        }
}
