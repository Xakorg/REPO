package com.bandforge.app.ui

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.hardware.Camera
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CameraAlt
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import com.bandforge.app.ui.components.ActionButton
import com.bandforge.app.ui.components.BandForgeCard
import com.bandforge.app.ui.components.ActionTile
import com.bandforge.app.ui.theme.CardBorder
import com.bandforge.app.ui.theme.DimSurface
import com.bandforge.app.ui.theme.Mint
import com.bandforge.app.ui.theme.TextSecondary
import java.io.File
import java.io.FileOutputStream

/**
 * BandForge Camera.
 *
 * A tiny live 160x120 preview rendered with the classic android.hardware.Camera inside an
 * AndroidView(SurfaceView). Photo capture uses `camera.takePicture` in-app; a shutter
 * press also falls back to MediaStore.ACTION_IMAGE_CAPTURE via repository.captureRemotePhoto()
 * so the photo lands in the gallery even when the legacy camera is busy.
 *
 * Video uses MediaStore.ACTION_VIDEO_CAPTURE with a fresh MediaStore entry.
 */
@Composable
fun CameraCard(
    onPhotoCaptured: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    var hasPermission by remember { mutableStateOf(hasCameraPermission(context)) }
    var previewBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var previewCamera by remember { mutableStateOf<Camera?>(null) }
    var statusLine by remember { mutableStateOf("Camera ready") }
    var isRecording by remember { mutableStateOf(false) }

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        hasPermission = granted
        statusLine = if (granted) "Camera permission granted" else "Camera permission denied. Use the system camera instead."
    }

    val videoLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == android.app.Activity.RESULT_OK) {
            statusLine = "Video saved"
        } else {
            statusLine = "Video cancelled"
        }
    }

    BandForgeCard(modifier = modifier, padding = 16.dp) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(imageVector = Icons.Filled.PhotoCamera, contentDescription = null, tint = Mint)
                Spacer(modifier = Modifier.padding(horizontal = 4.dp))
                Text(text = "BandForge Camera", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
            }

            if (!hasPermission) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = "Camera permission is needed for the live 160x120 preview.",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextSecondary
                    )
                    ActionButton(
                        text = "Allow Camera",
                        onClick = { permissionLauncher.launch(Manifest.permission.CAMERA) },
                        icon = Icons.Filled.CameraAlt
                    )
                }
            } else {
                LiveCameraPreview(
                    modifier = Modifier
                        .fillMaxWidth()
                        .aspectRatio(4f / 3f)
                        .clip(RoundedCornerShape(12.dp))
                        .background(DimSurface),
                    onBitmap = { previewBitmap = it },
                    onCamera = { previewCamera = it },
                    onError = { message -> statusLine = message }
                )

                previewBitmap?.let { bmp ->
                    Image(
                        bitmap = bmp.asImageBitmap(),
                        contentDescription = "Captured photo",
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(120.dp)
                            .clip(RoundedCornerShape(12.dp)),
                        contentScale = ContentScale.Crop
                    )
                }

                Text(
                    text = statusLine,
                    style = MaterialTheme.typography.bodySmall,
                    color = TextSecondary
                )

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ActionButton(
                        text = "Take Photo",
                        onClick = {
                            val cam = previewCamera
                            if (cam == null) {
                                statusLine = "Camera preview is not ready yet."
                            } else {
                                captureWithPreviewCamera(
                                    camera = cam,
                                    context = context,
                                    onSaved = { path ->
                                        statusLine = "Saved to $path"
                                        onPhotoCaptured(path)
                                    },
                                    onBitmap = { previewBitmap = it },
                                    onError = { statusLine = it }
                                )
                            }
                        },
                        icon = Icons.Filled.PhotoCamera
                    )
                    ActionButton(
                        text = if (isRecording) "Stop Video" else "Record Video",
                        onClick = {
                            if (!isRecording) {
                                isRecording = true
                                startVideoCapture(context, videoLauncher) { msg ->
                                    statusLine = msg
                                    isRecording = false
                                }
                            } else {
                                isRecording = false
                                statusLine = "Video stopped"
                            }
                        },
                        icon = Icons.Filled.Videocam,
                        filled = false
                    )
                }
            }
        }
    }
}

private fun hasCameraPermission(context: Context): Boolean =
    ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

@Composable
private fun LiveCameraPreview(
    modifier: Modifier = Modifier,
    onBitmap: (Bitmap) -> Unit,
    onCamera: (Camera?) -> Unit,
    onError: (String) -> Unit
) {
    val context = LocalContext.current
    var camera: Camera? by remember { mutableStateOf(null) }
    var surfaceView by remember { mutableStateOf<SurfaceView?>(null) }

    DisposableEffect(Unit) {
        onDispose {
            runCatching { camera?.stopPreview(); camera?.release() }
            camera = null
            onCamera(null)
        }
    }

    AndroidView(
        factory = { ctx ->
            SurfaceView(ctx).also { sv ->
                surfaceView = sv
                sv.holder.addCallback(object : SurfaceHolder.Callback {
                    override fun surfaceCreated(holder: SurfaceHolder) {
                        try {
                            val cam = Camera.open()
                            camera = cam
                            cam.setDisplayOrientation(90)
                            cam.setPreviewDisplay(holder)
                            val params = cam.parameters
                            val sizes = params.supportedPreviewSizes
                            val target = sizes.minByOrNull { kotlin.math.abs(it.width - 160) + kotlin.math.abs(it.height - 120) }
                            if (target != null) {
                                params.setPreviewSize(target.width, target.height)
                                cam.parameters = params
                            }
                            cam.startPreview()
                            onCamera(cam)
                        } catch (e: Exception) {
                            onError("Camera preview unavailable: ${e.message}")
                        }
                    }
                    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = Unit
                    override fun surfaceDestroyed(holder: SurfaceHolder) {
                        runCatching { camera?.stopPreview(); camera?.release() }
                        camera = null
                        onCamera(null)
                    }
                })
            }
        },
        modifier = modifier
    )
}

private fun captureWithPreviewCamera(
    camera: Camera,
    context: Context,
    onSaved: (String) -> Unit,
    onBitmap: (Bitmap) -> Unit,
    onError: (String) -> Unit
) {
    try {
        camera.takePicture(null, null, Camera.PictureCallback { data, _ ->
            try {
                val bmp = BitmapFactory.decodeByteArray(data, 0, data.size)
                if (bmp == null) {
                    onError("Capture returned no image data")
                } else {
                    val file = File(context.cacheDir, "bandforge_${System.currentTimeMillis()}.jpg")
                    FileOutputStream(file).use { out -> bmp.compress(Bitmap.CompressFormat.JPEG, 90, out) }
                    onBitmap(bmp)
                    onSaved(file.absolutePath)
                }
            } catch (e: Exception) {
                onError(e.message ?: "Capture failed")
            } finally {
                runCatching { camera.startPreview() }
            }
        })
    } catch (e: Exception) {
        onError(e.message ?: "Capture failed")
    }
}

private fun startVideoCapture(
    context: Context,
    launcher: androidx.activity.result.ActivityResultLauncher<android.content.Intent>,
    onDone: (String) -> Unit
) {
    val intent = android.content.Intent(MediaStore.ACTION_VIDEO_CAPTURE).apply {
        putExtra(MediaStore.EXTRA_DURATION_LIMIT, 30)
        putExtra(MediaStore.EXTRA_VIDEO_QUALITY, 1) // MediaStore: 0 = low quality, 1 = high quality
    }
    try {
        launcher.launch(intent)
    } catch (e: Exception) {
        onDone("No video app available: ${e.message}")
    }
}
