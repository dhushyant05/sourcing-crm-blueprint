package com.sourceeasy.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

/**
 * Keeps the app process (and its cached Flutter engine) alive while the staff app is in the background, so the Dart
 * live notification stream keeps raising chat / lead alerts. Without Firebase (FCM) this is the only way an Android app
 * can keep receiving website chat requests after it leaves the screen. Shows one silent, low-importance "listening"
 * notification (Android requires it for a foreground service). Started from the app while it is visible; stopped on
 * sign-out. Not sticky: if Android kills the process the service does not come back without the app.
 */
class ChatAlertService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val title = intent?.getStringExtra("title") ?: "Source Easy"
        val body = intent?.getStringExtra("body") ?: "Listening for customer chats"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            if (nm.getNotificationChannel(CHANNEL) == null) {
                nm.createNotificationChannel(NotificationChannel(CHANNEL, "Chat alerts (running)", NotificationManager.IMPORTANCE_MIN).apply {
                    setShowBadge(false); setSound(null, null); enableVibration(false)
                })
            }
        }
        val open = PendingIntent.getActivity(this, 0,
            packageManager.getLaunchIntentForPackage(packageName)!!.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_notify).setColor(0xFF2A9FD6.toInt())
            .setContentTitle(title).setContentText(body)
            .setOngoing(true).setSilent(true).setPriority(NotificationCompat.PRIORITY_MIN)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(open).build()
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING else ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                startForeground(NOTIF_ID, n, type)
            } else {
                startForeground(NOTIF_ID, n)
            }
        } catch (e: Exception) {
            // Android refused (e.g. started from the background on 12+): fall back to plain in-app delivery.
            stopSelf()
        }
        return START_NOT_STICKY
    }

    companion object {
        const val CHANNEL = "chat_alerts_bg"
        const val NOTIF_ID = 7301

        fun start(ctx: Context, title: String?, body: String?) {
            val i = Intent(ctx, ChatAlertService::class.java).putExtra("title", title).putExtra("body", body)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i) else ctx.startService(i)
        }

        fun stop(ctx: Context) { ctx.stopService(Intent(ctx, ChatAlertService::class.java)) }
    }
}
