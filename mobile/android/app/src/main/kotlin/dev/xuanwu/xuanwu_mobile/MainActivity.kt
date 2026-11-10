package dev.xuanwu.xuanwu_mobile

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.RingtoneManager
import android.os.Build
import android.provider.Settings
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private var speech: OnDeviceSpeech? = null
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == OnDeviceSpeech.PERMISSION_REQUEST) speech?.permissionComplete()
    }
    override fun onStop() { speech?.cancel(); super.onStop() }
    override fun onDestroy() { speech?.dispose(); super.onDestroy() }
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        speech = OnDeviceSpeech(this, flutterEngine.dartExecutor.binaryMessenger)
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
