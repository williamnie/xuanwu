package dev.xuanwu.xuanwu_mobile

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.provider.Settings
import android.webkit.MimeTypeMap
import androidx.core.app.NotificationCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File

class MainActivity : FlutterActivity() {
    private var shareChannel: MethodChannel? = null
    private var notifyChannel: MethodChannel? = null
    private var pendingShare: Map<String, Any>? = null
    private var pendingNotifyAction: Map<String, Any>? = null

    companion object {
        const val ACTION_DRAFT_SEND = "dev.xuanwu.xuanwu_mobile.ACTION_DRAFT_SEND"
        const val ACTION_DRAFT_REVISE = "dev.xuanwu.xuanwu_mobile.ACTION_DRAFT_REVISE"
        const val EXTRA_CARD_ID = "card_id"
        const val EXTRA_UPDATED_AT = "expected_updated_at"
        const val EXTRA_NOTIFY_ID = "notification_id"
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        captureIncomingIntent(intent, dispatchNow = false)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        captureIncomingIntent(intent, dispatchNow = true)
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel("decide", "要你定", NotificationManager.IMPORTANCE_HIGH)
            )
        }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "dev.xuanwu/device").setMethodCallHandler { call, result ->
            when (call.method) {
                "playNotificationSound" -> {
                    try {
                        playNotificationSound()
                        result.success(null)
                    } catch (_: RuntimeException) {
                        result.error("sound_unavailable", "通知声音不可用", null)
                    }
                }
                "notificationSettings" -> {
                    startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        }

        shareChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "dev.xuanwu/share").apply {
            setMethodCallHandler { call, result ->
                when (call.method) {
                    "consumeInitialShare" -> {
                        val payload = pendingShare
                        pendingShare = null
                        result.success(payload)
                    }
                    else -> result.notImplemented()
                }
            }
        }

        notifyChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "dev.xuanwu/notifications").apply {
            setMethodCallHandler { call, result ->
                when (call.method) {
                    "consumeInitialNotificationAction" -> {
                        val payload = pendingNotifyAction
                        pendingNotifyAction = null
                        result.success(payload)
                    }
                    "showDraftNotification" -> {
                        val id = (call.argument<Int>("id") ?: 1001)
                        val cardId = call.argument<String>("cardId") ?: ""
                        val updatedAt = call.argument<String>("expectedUpdatedAt") ?: ""
                        val title = call.argument<String>("title") ?: "玄武"
                        val body = call.argument<String>("body") ?: ""
                        val sendLabel = call.argument<String>("sendLabel") ?: "发送"
                        val reviseLabel = call.argument<String>("reviseLabel") ?: "改一下"
                        showDraftNotification(id, cardId, updatedAt, title, body, sendLabel, reviseLabel)
                        result.success(null)
                    }
                    "updateDraftNotification" -> {
                        val id = (call.argument<Int>("id") ?: 1001)
                        val title = call.argument<String>("title") ?: "玄武"
                        val body = call.argument<String>("body") ?: ""
                        updateDraftNotification(id, title, body)
                        result.success(null)
                    }
                    "cancelDraftNotification" -> {
                        val id = (call.argument<Int>("id") ?: 1001)
                        getSystemService(NotificationManager::class.java).cancel(id)
                        result.success(null)
                    }
                    else -> result.notImplemented()
                }
            }
        }
    }

    private fun captureIncomingIntent(intent: Intent?, dispatchNow: Boolean) {
        if (intent == null) return
        val action = intent.action ?: return

        if (action == ACTION_DRAFT_SEND || action == ACTION_DRAFT_REVISE) {
            val cardId = intent.getStringExtra(EXTRA_CARD_ID) ?: return
            val updatedAt = intent.getStringExtra(EXTRA_UPDATED_AT) ?: ""
            val notifyId = intent.getIntExtra(EXTRA_NOTIFY_ID, cardId.hashCode())
            val payload = mapOf(
                "action" to (if (action == ACTION_DRAFT_SEND) "send" else "revise"),
                "cardId" to cardId,
                "expectedUpdatedAt" to updatedAt,
                "notificationId" to notifyId
            )
            if (dispatchNow && notifyChannel != null) {
                notifyChannel?.invokeMethod("onNotificationAction", payload)
            } else {
                pendingNotifyAction = payload
            }
            return
        }

        if (action == Intent.ACTION_SEND || action == Intent.ACTION_SEND_MULTIPLE) {
            val shared = extractSharePayload(intent) ?: return
            if (dispatchNow && shareChannel != null) {
                shareChannel?.invokeMethod("onShareReceived", shared)
            } else {
                pendingShare = shared
            }
        }
    }

    private fun extractSharePayload(intent: Intent): Map<String, Any>? {
        val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim().orEmpty()
        val extraText = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim().orEmpty()
        val text = listOf(subject, extraText).filter { it.isNotEmpty() }.distinct().joinToString("\n")

        val uris = mutableListOf<Uri>()
        if (intent.action == Intent.ACTION_SEND) {
            val streamUri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableExtra(Intent.EXTRA_STREAM)
            }
            if (streamUri != null) uris.add(streamUri)
        } else if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
            val list = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
            }
            if (list != null) uris.addAll(list)
        }

        val files = mutableListOf<Map<String, String>>()
        for (uri in uris.take(10)) {
            val copied = copyUriToCache(uri)
            if (copied != null) {
                files.add(mapOf("path" to copied.first, "name" to copied.second))
            }
        }
        if (text.isEmpty() && files.isEmpty()) return null
        return mapOf("text" to text, "files" to files)
    }

    private fun copyUriToCache(uri: Uri): Pair<String, String>? {
        return try {
            val dir = File(cacheDir, "shared").apply { mkdirs() }
            var displayName = queryFileName(uri)
            val mime = contentResolver.getType(uri)
            val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: "jpg"
            if (displayName.isNullOrBlank()) {
                displayName = "shared_${System.currentTimeMillis()}.$ext"
            } else if (!displayName.contains('.')) {
                displayName = "$displayName.$ext"
            }
            val safeName = displayName.replace(Regex("[^a-zA-Z0-9._\\-\\u4e00-\\u9fff]"), "_")
            val target = File(dir, "${System.currentTimeMillis()}_$safeName")
            contentResolver.openInputStream(uri)?.use { input ->
                target.outputStream().use { output -> input.copyTo(output) }
            } ?: return null
            Pair(target.absolutePath, safeName)
        } catch (_: Exception) {
            null
        }
    }

    private fun queryFileName(uri: Uri): String? {
        return try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) cursor.getString(0) else null
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun showDraftNotification(
        id: Int,
        cardId: String,
        expectedUpdatedAt: String,
        title: String,
        body: String,
        sendLabel: String,
        reviseLabel: String
    ) {
        val manager = getSystemService(NotificationManager::class.java)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

        val sendIntent = Intent(this, MainActivity::class.java).apply {
            action = ACTION_DRAFT_SEND
            addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra(EXTRA_CARD_ID, cardId)
            putExtra(EXTRA_UPDATED_AT, expectedUpdatedAt)
            putExtra(EXTRA_NOTIFY_ID, id)
        }
        val reviseIntent = Intent(this, MainActivity::class.java).apply {
            action = ACTION_DRAFT_REVISE
            addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra(EXTRA_CARD_ID, cardId)
            putExtra(EXTRA_UPDATED_AT, expectedUpdatedAt)
            putExtra(EXTRA_NOTIFY_ID, id)
        }

        val sendPending = PendingIntent.getActivity(this, id * 2 + 1, sendIntent, flags)
        val revisePending = PendingIntent.getActivity(this, id * 2 + 2, reviseIntent, flags)

        val notification = NotificationCompat.Builder(this, "decide")
            .setSmallIcon(R.drawable.ic_stat_xuanwu)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(revisePending)
            .addAction(0, sendLabel, sendPending)
            .addAction(0, reviseLabel, revisePending)
            .build()
        manager.notify(id, notification)
    }

    private fun updateDraftNotification(id: Int, title: String, body: String) {
        val manager = getSystemService(NotificationManager::class.java)
        val notification = NotificationCompat.Builder(this, "decide")
            .setSmallIcon(R.drawable.ic_stat_xuanwu)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true)
            .build()
        manager.notify(id, notification)
    }

    private fun playNotificationSound() {
        val audio = getSystemService(AudioManager::class.java)
        val notifications = getSystemService(NotificationManager::class.java)
        if (audio.ringerMode != AudioManager.RINGER_MODE_NORMAL ||
            audio.getStreamVolume(AudioManager.STREAM_NOTIFICATION) == 0 ||
            notifications.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL) return
        val sound = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = notifications.getNotificationChannel("decide") ?: return
            if (channel.importance < NotificationManager.IMPORTANCE_DEFAULT) return
            channel.sound ?: return
        } else {
            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        }
        RingtoneManager.getRingtone(this, sound)?.apply {
            audioAttributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build()
            play()
        }
    }
}
