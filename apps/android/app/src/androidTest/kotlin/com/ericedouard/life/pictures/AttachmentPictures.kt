package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonArray
import org.junit.Test

/** Photos and files, from the field to the thread. */
class AttachmentPictures : Pictures() {
    @Test fun shared() = picture(
        "thread-shared-files", "Life", "A photo and a note shared from another app: in the tray over the field, up already, not sent.", Light, Dark, LargeText,
        files = MadeUpFiles::shared,
    ) { seeReady() }

    @Test fun refused() = picture(
        "thread-files-refused", "Life", "The computer took none of them: why, and a tap on one tries again. Send is off.",
        life = { MadeUpLife(refusesFiles = "The Mac’s disk is full.") }, files = MadeUpFiles::shared,
    ) { see("disk is full") }

    @Test fun menu() = picture("thread-add-menu", "Life", "What he can add: a shot of the camera, his photos, his files.", Light, Dark) {
        tapIcon("Add photos or files")
        see("Camera")
    }

    @Test fun sent() = picture("thread-sent-files", "Life", "An ask he sent with a photo and a note, over his words, then one of a photo alone.", Light, Dark, life = ::asked) {
        see("low sun")
    }

    @Test fun photo() = picture("file-photo", "A photo, full page", "The photo of his ask, whole, on the page's own ground.", Light, Dark, life = ::asked) {
        see("low sun")
        tapIcon("Hill.jpg")
        seeIcon("Back")
        waitUntilGone("Opening the file")
    }

    @Test fun saved() = picture("file-photo-saved", "A photo, full page", "Save has just put it in the phone's gallery: its tick, in place, beside Share.", Light, Dark, life = ::asked) {
        see("low sun")
        tapIcon("Hill.jpg")
        waitUntilGone("Opening the file")
        tapIcon("Save to Photos")
        seeIcon("Saved to Photos")
    }

    @Test fun sharedOut() = picture("file-photo-shared", "A photo's share sheet", "The phone's own sheet, with the photo in it.", life = ::asked) {
        see("low sun")
        tapIcon("Hill.jpg")
        waitUntilGone("Opening the file")
        tapIcon("Share")
        Thread.sleep(3_000)
    }

    @Test fun other() = picture("file-other", "A file, full page", "A note this app does not draw: its name, its size, and Open, in the phone's app for it.", life = ::asked) {
        see("low sun")
        scrollUp()
        scrollUp()
        tapIcon("Boiler quote.txt")
        see("Open")
    }

    @Test fun made() = picture("thread-made-file", "Life", "A spreadsheet an agent made, under Life's words.", Light, Dark, life = ::madeForHim) {
        seeIcon("Rent 2026.xlsx")
    }

    @Test fun madeOpened() = picture("file-made", "A file an agent made, full page", "Its name, its size, and Open, in the phone's app for it.", life = ::madeForHim) {
        tapIcon("Rent 2026.xlsx")
        see("Open")
    }

    private fun madeForHim(): MadeUpLife {
        val block = """[{"file":"file_${"b".repeat(64)}","name":"Rent 2026.xlsx","size":8421,"type":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}]"""
        return MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread(listOf(
            MadeUpDay.turn(1, "08:10", "Make me an Excel file with my rent", "Here it is, a line a month.\n```life:files\n$block\n```"),
        ))))
    }

    private fun asked(): MadeUpLife {
        val hill = file("a", "Hill.jpg", "image/jpeg", 48_000)
        return MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread(listOf(
            carrying(MadeUpDay.turn(1, "08:10", "Is this quote fair?", "It is 200 euros over the last two you had."), hill, file("b", "Boiler quote.txt", "text/plain", 2_250)),
            carrying(MadeUpDay.turn(2, "08:14", "", "A hill under a low sun."), hill),
        ))))
    }

    private fun file(id: String, name: String, type: String, size: Int): Map<String, Any> = mapOf("id" to "file_" + id.repeat(64), "name" to name, "type" to type, "size" to size)

    private fun carrying(turn: JsonObject, vararg files: Map<String, Any>) = JsonObject(turn + ("files" to buildJsonArray {
        files.forEach { file ->
            addJsonObject { file.forEach { (key, value) -> put(key, if (value is Int) JsonPrimitive(value) else JsonPrimitive(value as String)) } }
        }
    }))

    private fun Walk.seeReady() {
        seeIcon("Hill.jpg")
        seeIcon("Boiler quote.txt")
        // The rings end.
        Thread.sleep(3_000)
    }
}
