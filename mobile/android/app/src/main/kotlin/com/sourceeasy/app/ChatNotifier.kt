package com.sourceeasy.app

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput

/**
 * System notifications for the staff app. One notification per conversation (tag `se-chat-<id>`, id 0 — the same identity
 * FCM uses, so a push and a live alert replace each other), listing the latest lines. Chat alerts carry Reply (inline)
 * and Mark read actions handled by [NotifActionReceiver]. All alerts are grouped under one summary.
 */
object ChatNotifier {
    const val CHANNEL = "alerts_bell"
    const val GROUP = "se_alerts"
    const val KEY_REPLY = "se_reply_text"
    private val lines = HashMap<String, ArrayList<String>>()

    private fun bell(ctx: Context) = Uri.parse("android.resource://${ctx.packageName}/" + R.raw.bell)

    fun ensureChannel(ctx: Context, name: String = "Source Easy alerts") {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = ctx.getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CHANNEL) != null) return
        nm.createNotificationChannel(NotificationChannel(CHANNEL, name, NotificationManager.IMPORTANCE_HIGH).apply {
            setSound(bell(ctx), android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            enableVibration(true)
        })
        try { nm.deleteNotificationChannel("leads") } catch (_: Exception) {}
    }

    private fun allowed(ctx: Context) = Build.VERSION.SDK_INT < 33 || ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    fun show(ctx: Context, a: Map<String, Any?>) {
        ensureChannel(ctx, (a["channel"] as? String) ?: "Source Easy alerts")
        val tag = (a["tag"] as? String) ?: "se-${a["id"]}"
        val title = (a["title"] as? String) ?: "Source Easy"
        val line = (a["line"] as? String) ?: (a["body"] as? String) ?: ""
        val conv = a["conversationId"] as? String
        val list = synchronized(lines) { lines.getOrPut(tag) { ArrayList() }.also { it.add(line); while (it.size > 6) it.removeAt(0) }.toList() }
        val code = tag.hashCode()
        val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)!!.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        conv?.let { launch.putExtra("se_conversation_id", it) }
        (a["leadId"] as? String)?.let { launch.putExtra("se_lead_id", it) }
        (a["kind"] as? String)?.let { launch.putExtra("se_kind", it) }
        (a["notificationId"] as? String)?.let { launch.putExtra("se_notification_id", it) }
        val open = PendingIntent.getActivity(ctx, code, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val b = NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_notify).setColor(0xFF2A9FD6.toInt())
            .setContentTitle(if (list.size > 1) "$title (${list.size})" else title)
            .setContentText(line)
            .setPriority(NotificationCompat.PRIORITY_HIGH).setSound(bell(ctx))
            .setAutoCancel(true).setContentIntent(open).setGroup(GROUP)
            .setCategory(if (conv != null) NotificationCompat.CATEGORY_MESSAGE else NotificationCompat.CATEGORY_EVENT)
        if (list.size > 1) b.setStyle(NotificationCompat.InboxStyle().also { s -> list.forEach { s.addLine(it) } }.setSummaryText("${list.size} new"))
        else b.setStyle(NotificationCompat.BigTextStyle().bigText(line))
        if (conv != null && a["canReply"] == true) {
            val base = Intent(ctx, NotifActionReceiver::class.java).setPackage(ctx.packageName)
                .putExtra("conversationId", conv).putExtra("tag", tag).putExtra("notificationId", a["notificationId"] as? String)
            val replyPi = PendingIntent.getBroadcast(ctx, code + 1, Intent(base).setAction(NotifActionReceiver.ACTION_REPLY),
                PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0))
            val input = RemoteInput.Builder(KEY_REPLY).setLabel("Reply").build()
            b.addAction(NotificationCompat.Action.Builder(R.drawable.ic_stat_notify, "Reply", replyPi).addRemoteInput(input).setAllowGeneratedReplies(false).build())
            val readPi = PendingIntent.getBroadcast(ctx, code + 2, Intent(base).setAction(NotifActionReceiver.ACTION_READ),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            b.addAction(NotificationCompat.Action.Builder(R.drawable.ic_stat_notify, "Mark read", readPi).build())
        }
        if (!allowed(ctx)) return
        val nmc = NotificationManagerCompat.from(ctx)
        nmc.notify(tag, 0, b.build())
        // Group summary so several conversations collapse into one stack.
        nmc.notify("se-summary", 0, NotificationCompat.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_stat_notify).setColor(0xFF2A9FD6.toInt())
            .setContentTitle("Source Easy").setGroup(GROUP).setGroupSummary(true).setAutoCancel(true).setSilent(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN).build())
    }

    /** Replaces the alert with a short status (e.g. "Reply sent"), silently. */
    fun status(ctx: Context, tag: String, text: String) {
        if (!allowed(ctx)) return
        NotificationManagerCompat.from(ctx).notify(tag, 0, NotificationCompat.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_stat_notify)
            .setColor(0xFF2A9FD6.toInt()).setContentTitle("Source Easy").setContentText(text).setSilent(true).setAutoCancel(true)
            .setGroup(GROUP).setTimeoutAfter(4000).build())
    }

    fun cancel(ctx: Context, tag: String) {
        synchronized(lines) { lines.remove(tag) }
        NotificationManagerCompat.from(ctx).cancel(tag, 0)
    }
}
