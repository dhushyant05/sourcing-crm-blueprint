package com.sourceeasy.alertnotify

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

/**
 * Posts an alert notification for the customer app. The tap opens the app's launcher activity with the "se_target"
 * extra ("kind:id"), which the activity hands to Dart as a deep link. Used by the UI engine and by the background
 * worker's engine, so alerts also appear while the app is closed.
 */
class AlertNotifyPlugin : FlutterPlugin, MethodChannel.MethodCallHandler {
    private var context: Context? = null
    private var channel: MethodChannel? = null

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        context = binding.applicationContext
        channel = MethodChannel(binding.binaryMessenger, "sourceeasy.customer/alert_notify").also { it.setMethodCallHandler(this) }
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        channel?.setMethodCallHandler(null); channel = null; context = null
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        val c = context ?: return result.error("no_context", "No context", null)
        when (call.method) {
            "enabled" -> result.success(canPost(c))
            "show" -> try { result.success(show(c, call.argument<String>("title") ?: "Source Easy", call.argument<String>("body") ?: "", call.argument<String>("target"), call.argument<Int>("number") ?: 0)) }
                      catch (e: Exception) { result.error("notify_failed", e.message, null) }
            else -> result.notImplemented()
        }
    }

    companion object {
        const val CHANNEL = "customer_alerts_v2"

        fun canPost(c: Context): Boolean =
            (Build.VERSION.SDK_INT < 33 || c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
                NotificationManagerCompat.from(c).areNotificationsEnabled()

        private fun ensureChannel(c: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val nm = c.getSystemService(NotificationManager::class.java)
            if (nm.getNotificationChannel(CHANNEL) != null) return
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Messages and updates", NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
                    AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                enableVibration(true)
            })
        }

        fun show(c: Context, title: String, body: String, target: String?, number: Int = 0): Boolean {
            if (!canPost(c)) return false
            ensureChannel(c)
            val nid = (System.currentTimeMillis() % 100000).toInt()
            val launch = c.packageManager.getLaunchIntentForPackage(c.packageName)?.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP) ?: return false
            if (!target.isNullOrEmpty() && target.length <= 120) launch.putExtra("se_target", target)
            val open = PendingIntent.getActivity(c, nid, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val icon = c.resources.getIdentifier("ic_stat_notify", "drawable", c.packageName).takeIf { it != 0 } ?: c.applicationInfo.icon
            val n = NotificationCompat.Builder(c, CHANNEL).setSmallIcon(icon).setColor(0xFF0E7490.toInt())
                .setContentTitle(title).setContentText(body).setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_MAX).setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC).setDefaults(NotificationCompat.DEFAULT_ALL)
                .setAutoCancel(true).setContentIntent(open)
                .apply { if (number > 0) setNumber(number) }
                .build()
            NotificationManagerCompat.from(c).notify(nid, n)
            return true
        }
    }
}
