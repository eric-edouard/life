package com.ericedouard.life.shell

/** What a `life:` ref names, by the server's one grammar (`parseRef`, `memory/refs.ts`), as the iPhone's `LifeRef`
 * reads it; both are held to `ref_kinds.json`. A malformed ref reads as its nearest kind, and Life says what is wrong. */
data class LifeRef(val kind: String, val part: String? = null, val isThread: Boolean = false) {
    companion object {
        private val askPage = Regex("ask/[a-z_]+")
        private val thread = Regex("[^/]+/thread(/before/[^/]+)?")
        private val visual = Regex("visual:[1-9]\\d*(:(0|[1-9]\\d*))?")
        private val id = Regex("(apt|dec|ep|matter|entry|obs|unit)_[0-9a-f]{12}")
        private val turn = Regex("[^:\\s]+:\\d+@\\S+")
        private val kindOfId = mapOf(
            "apt" to "appointment", "dec" to "requestForOwner", "ep" to "episode", "matter" to "matter",
            "entry" to "matter", "obs" to "observation", "unit" to "unit",
        )

        fun of(ref: String): LifeRef = when {
            askPage.matches(ref) -> LifeRef("ask")
            listOf("person:", "project:", "area:").any(ref::startsWith) ->
                LifeRef("person", ref.split("/").getOrNull(1)?.ifEmpty { null })
            ref.startsWith("msg:") -> LifeRef("message")
            ref.startsWith("chat:") -> LifeRef("chat")
            thread.matches(ref) -> LifeRef("matter", isThread = true)
            ref.startsWith("file:") -> LifeRef("file")
            ref.startsWith("payments-days:") -> LifeRef("payments")
            ref.startsWith("payment-slip:") -> LifeRef("slip")
            visual.matches(ref) -> LifeRef("visual")
            id.matches(ref) -> LifeRef(kindOfId.getValue(ref.substringBefore('_')))
            turn.matches(ref) -> LifeRef("turn")
            else -> LifeRef("conversation")
        }
    }
}
