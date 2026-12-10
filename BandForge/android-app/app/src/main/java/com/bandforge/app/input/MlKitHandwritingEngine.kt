package com.bandforge.app.input

import android.content.Context
import android.util.Log
import com.bandforge.app.model.InkStroke
import com.google.mlkit.common.model.DownloadConditions
import com.google.mlkit.common.model.RemoteModelManager
import com.google.mlkit.vision.digitalink.DigitalInkRecognition
import com.google.mlkit.vision.digitalink.DigitalInkRecognizer
import com.google.mlkit.vision.digitalink.DigitalInkRecognizerOptions
import com.google.mlkit.vision.digitalink.Ink
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognitionModel
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognitionModelIdentifier
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

/**
 * Offline Google ML Kit Digital Ink recogniser (en-US).
 *
 * The watch exposes a 4x4 tap grid, so its "scribble" arrives as a sequence of cell centres.
 * The UI smooths those cells into a polyline, and this engine feeds the resulting strokes to
 * ML Kit. The model is downloaded once and then works with no network, which matters because
 * the companion is often used while the phone is the only connected device.
 */
class MlKitHandwritingEngine(context: Context) {

    private val appContext = context.applicationContext
    private var recognizer: DigitalInkRecognizer? = null

    private val modelIdentifier: DigitalInkRecognitionModelIdentifier? by lazy {
        runCatching { DigitalInkRecognitionModelIdentifier.fromLanguageTag(LANGUAGE_TAG) }
            .onFailure { Log.w(TAG, "Digital Ink language $LANGUAGE_TAG unavailable", it) }
            .getOrNull()
    }

    private val model: DigitalInkRecognitionModel? by lazy {
        modelIdentifier?.let { DigitalInkRecognitionModel.builder(it).build() }
    }

    suspend fun ensureModel(): Result<Unit> {
        val recognitionModel = model
            ?: return Result.failure(IllegalStateException("ML Kit digital ink model unavailable"))
        return suspendCancellableCoroutine { continuation ->
            val manager = RemoteModelManager.getInstance()
            manager.isModelDownloaded(recognitionModel)
                .addOnSuccessListener { downloaded ->
                    if (downloaded) {
                        if (continuation.isActive) continuation.resume(Result.success(Unit))
                        return@addOnSuccessListener
                    }
                    manager.download(
                        recognitionModel,
                        DownloadConditions.Builder().build()
                    )
                        .addOnSuccessListener {
                            if (continuation.isActive) continuation.resume(Result.success(Unit))
                        }
                        .addOnFailureListener { error ->
                            if (continuation.isActive) continuation.resume(Result.failure(error))
                        }
                }
                .addOnFailureListener { error ->
                    if (continuation.isActive) continuation.resume(Result.failure(error))
                }
        }
    }

    suspend fun recognize(strokes: List<InkStroke>): Result<String> {
        val usable = strokes.filter { it.points.isNotEmpty() }
        if (usable.isEmpty()) {
            return Result.failure(IllegalArgumentException("No ink to recognise"))
        }
        val recognitionModel = model
            ?: return Result.failure(IllegalStateException("ML Kit digital ink model unavailable"))
        val inkBuilder = Ink.builder()
        for (stroke in usable) {
            val strokeBuilder = Ink.Stroke.builder()
            for (point in stroke.points) {
                strokeBuilder.addPoint(Ink.Point.create(point.x, point.y, point.t))
            }
            inkBuilder.addStroke(strokeBuilder.build())
        }
        val ink = inkBuilder.build()
        val options = DigitalInkRecognizerOptions.builder(recognitionModel).build()
        val client = recognizer ?: DigitalInkRecognition.getClient(options).also { recognizer = it }
        return suspendCancellableCoroutine { continuation ->
            client.recognize(ink)
                .addOnSuccessListener { result ->
                    val text = result.candidates.firstOrNull()?.text.orEmpty()
                    if (continuation.isActive) continuation.resume(Result.success(text))
                }
                .addOnFailureListener { error ->
                    if (continuation.isActive) continuation.resume(Result.failure(error))
                }
        }
    }

    fun close() {
        recognizer?.close()
        recognizer = null
    }

    companion object {
        private const val TAG = "MlKitHandwriting"
        private const val LANGUAGE_TAG = "en-US"
    }
}
