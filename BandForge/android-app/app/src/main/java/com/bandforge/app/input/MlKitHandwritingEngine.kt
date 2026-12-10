package com.bandforge.app.input

import android.content.Context
import android.util.Log
import com.bandforge.app.model.InkStroke
import com.google.mlkit.common.model.DownloadConditions
import com.google.mlkit.common.model.RemoteModelManager
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognition
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognizer
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognizerOptions
import com.google.mlkit.vision.digitalink.recognition.Ink
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognitionModel
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognitionModelIdentifier
import com.google.mlkit.vision.digitalink.common.RecognitionResult
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

/** Offline Google ML Kit Digital Ink recogniser (en-US). */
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
                    manager.download(recognitionModel, DownloadConditions.Builder().build())
                        .addOnSuccessListener {
                            if (continuation.isActive) continuation.resume(Result.success(Unit))
                        }
                        .addOnFailureListener { error: Exception ->
                            if (continuation.isActive) continuation.resume(Result.failure(error))
                        }
                }
                .addOnFailureListener { error: Exception ->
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
        val options = DigitalInkRecognizerOptions.builder(recognitionModel).build()
        val client = recognizer ?: DigitalInkRecognition.getClient(options).also { recognizer = it }
        return suspendCancellableCoroutine { continuation ->
            client.recognize(inkBuilder.build())
                .addOnSuccessListener { result: RecognitionResult ->
                    val text = result.candidates.firstOrNull()?.text.orEmpty()
                    if (continuation.isActive) continuation.resume(Result.success(text))
                }
                .addOnFailureListener { error: Exception ->
                    if (continuation.isActive) continuation.resume(Result.failure(error))
                }
        }
    }

    /** ML Kit's DigitalInkRecognizer API has no close method; drop our reference instead. */
    fun close() {
        recognizer = null
    }

    companion object {
        private const val TAG = "MlKitHandwriting"
        private const val LANGUAGE_TAG = "en-US"
    }
}
