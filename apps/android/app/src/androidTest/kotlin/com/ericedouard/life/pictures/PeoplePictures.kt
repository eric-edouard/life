package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import org.junit.Test

/** Nobody here exists. */
class PeoplePictures : Pictures() {
    @Test fun faces() = picture("thread-faces", "Life", "Faces Life shows in an answer: a person round, an organization a rounded square.", Light, Dark, LargeText, life = ::life) {
        seeIcon("Padaria do Largo")
    }

    @Test fun person() = picture(
        "person", "Profile", "A person: how to reach them, their matters, Life's reading and their details.", Light, Dark, LargeText, life = ::life,
    ) {
        tapIcon("Inês Carvalho")
        see("Active matters")
    }

    @Test fun organization() = picture("organization", "Profile", "An organization with no way in: the people he knows there.", Light, life = ::life) {
        tapIcon("Padaria do Largo")
        see("until 2025")
    }

    private fun life() = MadeUpLife(mapOf(
        "read_life_conversation" to MadeUpDay.thread(listOf(MadeUpDay.turn(
            2, "08:31", "Who helps with the party?", "These two:\n```life:pictures\n[\"life:person:ines\",\"life:person:padaria\"]\n```",
        ))),
        "fetch person:ines/now" to """{"ref":"person:ines","name":"Inês Carvalho","kind":"person","line":"your cousin, in Porto",
            "reach":[
              {"network":"whatsapp","label":"WhatsApp","accounts":[{"handle":"+351900000001","title":"Inês","lastAt":"2026-12-17T08:12:00.000Z","open":{"lands":"chat","url":"https://wa.me/351900000001"}}]},
              {"network":"call","label":"Call","accounts":[{"handle":"+351900000001","open":{"lands":"call","url":"tel:+351900000001"}},{"handle":"+351900000002","title":"Work","open":{"lands":"call","url":"tel:+351900000002"}}]},
              {"network":"mail","label":"Mail","accounts":[{"handle":"ines@mail.example","lastAt":"2026-11-30T10:00:00.000Z","open":{"lands":"chat","url":"mailto:ines@mail.example"}}]}],
            "open":[{"id":"matter_aaaaaaaaaaaa","name":"Theo’s birthday party"},{"id":"matter_bbbbbbbbbbbb","name":"Trip to Porto in March"}],
            "situation":[{"markdown":"Inês is the cousin you plan family things with. She **owes you** an answer on the cake since Tuesday.","cites":[]}],
            "details":[{"kind":"birthday","text":"Birthday 14 March"},{"kind":"home","text":"Porto"}]}""",
        "fetch person:padaria/now" to """{"ref":"person:padaria","name":"Padaria do Largo","kind":"organization","line":"the bakery downstairs","people":[
              {"party":{"ref":"person:rui","name":"Rui Tavares","kind":"person"},"role":"baker"},
              {"party":{"ref":"person:nadia","name":"Nadia Okafor","kind":"person"},"role":"at the counter","until":2025}]}""",
    ))
}
