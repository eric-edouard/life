package com.ericedouard.life.files

import android.content.ActivityNotFoundException
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.OpenMultipleDocuments
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.TakePicture
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.files.FileIntake.From
import com.ericedouard.life.ui.Brand
import java.io.File

/** "+", before the words of the field that speaks to `subject`: the camera, his photos, his files. Android's own pickers
 * show them, so Life asks for no permission and sees only what he picks. */
@Composable
fun AttachKey(app: App, subject: String) {
    val context = LocalContext.current
    val brand = Brand.current
    var isOpen by remember { mutableStateOf(false) }
    // Where the camera writes his shot: kept, as Android may end Life while the camera is open.
    var shot by rememberSaveable { mutableStateOf<String?>(null) }
    fun shotFile(name: String) = File(context.cacheDir, "camera/$name/Photo.jpg")
    fun uriOf(file: File) = FileProvider.getUriForFile(context, "${context.packageName}.camera", file)

    val photos = rememberLauncherForActivityResult(PickMultipleVisualMedia()) { app.attach(subject, it, From.Photos) }
    val files = rememberLauncherForActivityResult(OpenMultipleDocuments()) { app.attach(subject, it, From.Files) }
    val camera = rememberLauncherForActivityResult(TakePicture()) { isTaken ->
        val file = shotFile(shot ?: return@rememberLauncherForActivityResult)
        shot = null
        if (isTaken) app.attach(subject, listOf(uriOf(file)), From.Camera) { file.parentFile?.deleteRecursively() }
        else file.parentFile?.deleteRecursively()
    }
    fun open(launch: () -> Unit) {
        isOpen = false
        try {
            launch()
        } catch (_: ActivityNotFoundException) {
            app.toasts.say("No app on this phone can do that.")
        }
    }

    Box(Modifier.padding(vertical = 2.dp)) {
        IconButton({ isOpen = true }) { Icon(painterResource(R.drawable.ic_plus), contentDescription = "Add photos or files", tint = brand.ink) }
        DropdownMenu(isOpen, { isOpen = false }) {
            @Composable fun item(icon: Int, says: String, launch: () -> Unit) =
                DropdownMenuItem({ Text(says) }, { open(launch) }, leadingIcon = { Icon(painterResource(icon), contentDescription = null) })
            item(R.drawable.ic_camera, "Camera") {
                val name = System.currentTimeMillis().toString()
                val file = shotFile(name)
                file.parentFile?.mkdirs()
                shot = name
                camera.launch(uriOf(file))
            }
            item(R.drawable.ic_photo, "Photos") { photos.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly)) }
            item(R.drawable.ic_doc, "Files") { files.launch(arrayOf("*/*")) }
        }
    }
}
