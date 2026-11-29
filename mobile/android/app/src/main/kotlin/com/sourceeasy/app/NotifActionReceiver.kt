package com.sourceeasy.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput
import io.flutter.embedding.engine.FlutterEngineCache
import io.flutter.plugin.common.MethodChannel

/**
 * Reply / Mark read from a chat notification. The request is handed to the running Dart side (cached engine; it holds the
 * session) which sends it like any reply (queued if offline). If the app is not running, the user is asked to open it.
 */
class NotifActionReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_REPLY = "com.sourceeasy.app.NOTIF_REPLY"
        const val ACTION_READ = "com.sourceeasy.app.NOTIF_READ"
    }

    override fun onReceive(ctx: Context, i: Intent) {
        val conv = i.getStringExtra("conversationId") ?: return
        val tag = i.getStringExtra("tag") ?: "se-chat-$conv"
        val reply = i.action == ACTION_REPLY
        val text = if (reply) RemoteInput.getResultsFromIntent(i)?.getCharSequence(ChatNotifier.KEY_REPLY)?.toString()?.trim() else null
        if (reply && text.isNullOrEmpty()) return
        val engine = FlutterEngineCache.getInstance().get(MainActivity.ENGINE_ID)
        if (engine == null) { ChatNotifier.status(ctx, tag, "Open Source Easy to reply"); return }
        val pending = goAsync()
        val args = mapOf("action" to (if (reply) "reply" else "read"), "conversationId" to conv, "text" to text, "notificationId" to i.getStringExtra("notificationId"))
        MethodChannel(engine.dartExecutor.binaryMessenger, "sourceeasy/notify").invokeMethod("notifAction", args, object : MethodChannel.Result {
            override fun success(r: Any?) {
                if (r == true) { if (reply) ChatNotifier.status(ctx, tag, "Reply sent") else ChatNotifier.cancel(ctx, tag) }
                else ChatNotifier.status(ctx, tag, if (reply) "Not sent — open the app to retry" else "Could not mark as read")
                pending.finish()
            }
            override fun error(code: String, msg: String?, details: Any?) { ChatNotifier.status(ctx, tag, "Not sent — open the app to retry"); pending.finish() }
            override fun notImplemented() { ChatNotifier.status(ctx, tag, "Open Source Easy to reply"); pending.finish() }
        })
    }
}
