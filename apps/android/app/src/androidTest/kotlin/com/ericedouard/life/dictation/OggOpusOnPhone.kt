package com.ericedouard.life.dictation

import android.media.MediaExtractor
import android.media.MediaFormat
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Android's own Opus encoder into Life's file, read back by Android's own reader. */
class OggOpusOnPhone {
    @Test fun aRecordingIsWholeAndTheSameEachTime() {
        // 2.35 s of a made-up tone.
        val samples = 37_600
        val pcm = ByteArray(samples * 2)
        for (at in 0 until samples) {
            val sample = (sin(2 * PI * 440 * at / 16_000) * 12_000).toInt()
            pcm[2 * at] = sample.toByte()
            pcm[2 * at + 1] = (sample shr 8).toByte()
        }
        val ogg = OggOpus.encode(pcm)
        assertArrayEquals("sent again, his computer must know it", ogg, OggOpus.encode(pcm))
        val file = File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "tone.ogg").apply { writeBytes(ogg) }
        val reader = MediaExtractor()
        try {
            reader.setDataSource(file.path)
            val format = reader.getTrackFormat(0)
            assertEquals(MediaFormat.MIMETYPE_AUDIO_OPUS, format.getString(MediaFormat.KEY_MIME))
            assertEquals(1, format.getInteger(MediaFormat.KEY_CHANNEL_COUNT))
            assertTrue("as long as it was", abs(format.getLong(MediaFormat.KEY_DURATION) - 2_350_000) < 30_000)
        } finally {
            reader.release()
            file.delete()
        }
    }
}
