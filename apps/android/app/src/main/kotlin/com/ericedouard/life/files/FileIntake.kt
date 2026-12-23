package com.ericedouard.life.files

import android.content.ContentResolver
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BlendMode
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.PixelFormat
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.toasts.Toasts
import java.io.File
import java.io.IOException
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Copies what he picked, took or shared into the app at once: another app's leave to read it is short. A picture goes as
 * a JPEG at 0.8, its long edge at most 3072 pixels (never enlarged), as from the iPhone: about 1 MB, small text on a
 * photographed page still readable, and none of the camera's notes on where it was. One picked in Files goes as it is,
 * as does every other file. What stays out is said, with why; he can cancel what takes long.
 */
class FileIntake(private val context: Context, private val toasts: Toasts) {
    enum class From(val shrinks: Boolean) { Photos(true), Camera(true), Files(false), Share(true) }

    class LeftOut(val name: String, val why: String)

    private class CannotTake(val name: String, why: String) : Exception(why)
    private var turns = 0

    /** What of `uris` could be copied into `home`, in their order. Cancelled by him or its caller, `home` is the caller's to delete. */
    suspend fun take(uris: List<Uri>, home: File, from: From): List<FileItem> {
        if (uris.isEmpty()) return emptyList()
        val subject = "adding-${turns++}"
        val leftOut = mutableListOf<LeftOut>()
        val taken = try {
            coroutineScope {
                val whole = coroutineContext.job
                // Most are there before he could read it.
                val saying = launch {
                    delay(SAID_AFTER_MILLIS)
                    toasts.stand(Toast("Adding to Life…", action = Toast.Action("Cancel") { whole.cancel() }), subject)
                }
                withContext(Dispatchers.IO) {
                    home.mkdirs()
                    uris.mapIndexedNotNull { index, uri ->
                        val item = FileItem(File(home, FileItem.name(0, index)))
                        try {
                            copy(uri, item, from)
                            item
                        } catch (e: CannotTake) {
                            item.folder.deleteRecursively()
                            leftOut += LeftOut(e.name, e.message.orEmpty())
                            null
                        }
                    }
                }.also { saying.cancel() }
            }
        } finally {
            toasts.withdraw(subject)
        }
        toastOf(leftOut)?.let { toasts.post(it, millis = 8_000) }
        return taken
    }

    private suspend fun copy(uri: Uri, item: FileItem, from: From) {
        val resolver = context.contentResolver
        var name = "File"
        try {
            // Another app could name Life's own files here: only another app's are taken, but the camera's, asked for by Life.
            val isOurs = uri.authority.orEmpty().substringAfterLast('@').startsWith(context.packageName)
            if (uri.scheme != ContentResolver.SCHEME_CONTENT || (isOurs && from != From.Camera)) throw CannotTake(name, UNREADABLE)
            val type = resolver.getType(uri)
            name = if (from == From.Photos || from == From.Camera) "Photo.jpg" else plainName(nameOf(resolver, uri))
            if (type == DocumentsContract.Document.MIME_TYPE_DIR) throw CannotTake(name, "Life takes files, not folders.")
            if (!item.folder.mkdir()) throw IOException("no folder")
            val stream = resolver.openInputStream(uri) ?: throw CannotTake(name, UNREADABLE)
            stream.use { input ->
                item.bytes.outputStream().use { output ->
                    val piece = ByteArray(64 * 1024)
                    while (true) {
                        currentCoroutineContext().ensureActive()
                        val read = input.read(piece)
                        if (read < 0) break
                        output.write(piece, 0, read)
                    }
                }
            }
            if (item.bytes.length() == 0L) throw CannotTake(name, "It is empty.")
            val plain = plainType(type)
            if (from.shrinks && plain.startsWith("image/") && ImageDecoder.isMimeTypeSupported(plain)) {
                shrink(item)
                name = jpegName(name)
                item.write(FileAbout(name, "image/jpeg"))
            } else {
                item.write(FileAbout(name, plain))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: CannotTake) {
            throw e
        } catch (_: Exception) {
            // Another app's words and streams: whatever goes wrong there is only a file that cannot be read.
            throw CannotTake(name, if (item.folder.parentFile!!.usableSpace < FULL_BYTES) "This phone is full." else UNREADABLE)
        }
    }

    private fun nameOf(resolver: ContentResolver, uri: Uri): String? =
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }

    /** Upright, as its notes say it was held; what was see-through is white. */
    private fun shrink(item: FileItem) {
        val picture = ImageDecoder.decodeBitmap(ImageDecoder.createSource(item.bytes)) { decoder, info, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            val (width, height) = within(info.size.width, info.size.height, LONG_EDGE)
            decoder.setTargetSize(width, height)
            decoder.setPostProcessor { it.drawColor(Color.WHITE, BlendMode.DST_OVER); PixelFormat.OPAQUE }
        }
        val small = File(item.folder, "small")
        val isWhole = small.outputStream().use { picture.compress(Bitmap.CompressFormat.JPEG, 80, it) }
        picture.recycle()
        if (!isWhole || !small.renameTo(item.bytes)) throw IOException("not written")
    }

    companion object {
        private const val LONG_EDGE = 3072
        private const val SAID_AFTER_MILLIS = 400L
        private const val FULL_BYTES = 5_000_000L
        private const val UNREADABLE = "It couldn’t be read."
        private val TYPE = Regex("^[a-z]+/[a-z0-9.+-]+$")

        fun within(width: Int, height: Int, longEdge: Int): Pair<Int, Int> {
            val scale = minOf(1f, longEdge.toFloat() / maxOf(width, height))
            return maxOf(1, (width * scale).roundToInt()) to maxOf(1, (height * scale).roundToInt())
        }

        /** A name as an ask may carry it: short, with nothing but words in it. */
        fun plainName(name: String?): String =
            name.orEmpty().filterNot { it.isISOControl() }.trim().take(200).dropLastWhile { it.isHighSurrogate() }.ifEmpty { "File" }

        /** A type as an ask may carry it. */
        fun plainType(type: String?): String =
            type?.substringBefore(';')?.trim()?.lowercase()?.takeIf { it.length <= 100 && TYPE.matches(it) } ?: "application/octet-stream"

        fun jpegName(name: String): String = name.substringBeforeLast('.').ifEmpty { "Photo" } + ".jpg"

        /** What stayed out, and why. */
        fun toastOf(leftOut: List<LeftOut>): Toast? = when (leftOut.size) {
            0 -> null
            1 -> Toast("${leftOut[0].name} wasn’t added", detail = leftOut[0].why, tone = Toast.Tone.Problem)
            else -> Toast("${leftOut.size} files weren’t added", more = leftOut.joinToString("\n") { "${it.name}: ${it.why}" }, tone = Toast.Tone.Problem)
        }
    }
}
