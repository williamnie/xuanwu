package dev.xuanwu.xuanwu_mobile

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/** speech_to_text 7.x channel adapter. Never creates a network-capable recognizer. */
class OnDeviceSpeech(private val activity: Activity, messenger: BinaryMessenger) {
    companion object { const val PERMISSION_REQUEST = 65031 }
    private val channel = MethodChannel(messenger, "plugin.csdcorp.com/speech_to_text")
    private var recognizer: SpeechRecognizer? = null
    private var permissionResult: MethodChannel.Result? = null
    private var generation = 0
    private fun available() = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(activity)
    private fun permitted() = activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    init {
        // Installed after plugin registration: use its Dart model/parser, with a fail-closed Android engine.
        channel.setMethodCallHandler { call, result ->
            when (call.method) {
                "has_permission" -> result.success(permitted())
                "has_on_device_support" -> result.success(available())
                "initialize" -> {
                    if (!available()) result.success(false)
                    else if (permitted()) result.success(true)
                    else if (permissionResult != null) result.success(false)
                    else {
                        permissionResult = result
                        activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), PERMISSION_REQUEST)
                    }
                }
                "locales" -> result.success(listOf("${Locale.getDefault().toLanguageTag()}:${Locale.getDefault().displayName}"))
                "listen" -> {
                    if (call.argument<Boolean>("onDevice") != true || !available() || !permitted()) {
                        result.error("on_device_unavailable", "On-device recognition unavailable", null)
                    } else {
                        try { listen(call.argument<String>("localeId")); result.success(true) }
                        catch (_: Exception) { cancel(); result.error("on_device_unavailable", "On-device recognition unavailable", null) }
                    }
                }
                "stop" -> { recognizer?.stopListening(); result.success(null) }
                "cancel" -> { cancel(); result.success(null) }
                else -> result.notImplemented()
            }
        }
    }
    fun permissionComplete() {
        permissionResult?.success(permitted() && available()); permissionResult = null
    }
    private fun listen(locale: String?) {
        cancel()
        val current = generation
        if (Build.VERSION.SDK_INT < 31) throw IllegalStateException("On-device recognition unavailable")
        recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(activity).also { engine ->
            engine.setRecognitionListener(object : RecognitionListener {
                private fun emit(method: String, value: Any) { if (current == generation) channel.invokeMethod(method, value) }
                private fun words(results: Bundle?, final: Boolean) {
                    val alternatives = JSONArray()
                    results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.forEach { text ->
                        alternatives.put(JSONObject().put("recognizedWords", text).put("confidence", -1.0))
                    }
                    emit("textRecognition", JSONObject().put("alternates", alternatives).put("resultType", if (final) 2 else 0).toString())
                }
                override fun onReadyForSpeech(params: Bundle?) { emit("notifyStatus", "listening") }
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) { emit("soundLevelChange", rmsdB.toDouble()) }
                override fun onBufferReceived(buffer: ByteArray?) {} // Never persist or forward audio.
                override fun onEndOfSpeech() { emit("notifyStatus", "notListening") }
                override fun onError(error: Int) {
                    emit("notifyError", JSONObject().put("errorMsg", "on_device_error_$error").put("permanent", true).toString())
                    emit("notifyStatus", "done")
                }
                override fun onResults(results: Bundle?) { words(results, true); emit("notifyStatus", "done") }
                override fun onPartialResults(partialResults: Bundle?) { words(partialResults, false) }
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            engine.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale ?: Locale.getDefault().toLanguageTag())
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            })
        }
    }
    fun cancel() { generation++; recognizer?.cancel(); recognizer?.destroy(); recognizer = null }
    fun dispose() { cancel(); permissionResult?.success(false); permissionResult = null; channel.setMethodCallHandler(null) }
}
