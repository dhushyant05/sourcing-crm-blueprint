package com.sourceeasy.app

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.embedding.engine.FlutterEngineCache
import io.flutter.plugin.common.MethodChannel
import java.io.File
import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.pm.PackageManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/** OTA install bridge: unknown-sources permission check/settings and launching the package installer via FileProvider. */
class MainActivity : FlutterFragmentActivity() {
    private var installer: MethodChannel? = null
    private val ACTION_INSTALL_STATUS = "com.sourceeasy.app.INSTALL_STATUS"

    /** PackageInstaller session: streams the APK into the installer (no file URI sharing, works on MIUI/ColorOS). */
    private fun installWithSession(f: File) {
        val pi = packageManager.packageInstaller
        val params = android.content.pm.PackageInstaller.SessionParams(android.content.pm.PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(android.content.pm.PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = pi.createSession(params)
        pi.openSession(id).use { session ->
            f.inputStream().use { input -> session.openWrite("app.apk", 0, f.length()).use { out -> input.copyTo(out); session.fsync(out) } }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            val status = PendingIntent.getBroadcast(this, id, Intent(ACTION_INSTALL_STATUS).setPackage(packageName), flags)
            session.commit(status.intentSender)
        }
    }

    private val statusReceiver = object : android.content.BroadcastReceiver() {
        override fun onReceive(c: android.content.Context, i: Intent) {
            when (val st = i.getIntExtra(android.content.pm.PackageInstaller.EXTRA_STATUS, -999)) {
                android.content.pm.PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                    @Suppress("DEPRECATION") val confirm = i.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                    if (confirm != null) startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
                android.content.pm.PackageInstaller.STATUS_SUCCESS -> {}
                else -> installer?.invokeMethod("installFailed", mapOf("status" to st,
                    "message" to (i.getStringExtra(android.content.pm.PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "status $st")))
            }
        }
    }

    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        super.onCreate(savedInstanceState)
        val filter = android.content.IntentFilter(ACTION_INSTALL_STATUS)
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(statusReceiver, filter, android.content.Context.RECEIVER_NOT_EXPORTED)
        else registerReceiver(statusReceiver, filter)
    }

    private var notify: MethodChannel? = null

    /** Extras of a tapped chat / lead notification, for Dart to open the thread. */
    private fun targetOf(i: Intent?): Map<String, String?>? {
        // Own alerts use se_* extras; a tapped FCM push carries its data keys (conversationId, leadId, kind, id).
        val conv = i?.getStringExtra("se_conversation_id") ?: i?.getStringExtra("conversationId")?.takeIf { it.isNotEmpty() }
        val lead = i?.getStringExtra("se_lead_id") ?: i?.getStringExtra("leadId")?.takeIf { it.isNotEmpty() }
        if (conv == null && lead == null) return null
        return mapOf("conversationId" to conv, "leadId" to lead, "kind" to (i?.getStringExtra("se_kind") ?: i?.getStringExtra("kind")), "notificationId" to (i?.getStringExtra("se_notification_id") ?: i?.getStringExtra("id")))
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val t = targetOf(intent) ?: return
        setIntent(intent)
        notify?.invokeMethod("openTarget", t)
    }

    /**
     * One long-lived engine: when the activity is closed (e.g. swiped away) while ChatAlertService runs, the Dart side
     * (live notification stream) keeps running instead of being torn down with the activity.
     */
    override fun provideFlutterEngine(context: android.content.Context): FlutterEngine? {
        val cache = FlutterEngineCache.getInstance()
        return cache.get(ENGINE_ID) ?: FlutterEngine(context.applicationContext).also { cache.put(ENGINE_ID, it) }
    }

    companion object { const val ENGINE_ID = "sourceeasy_main" }

    override fun onDestroy() { try { unregisterReceiver(statusReceiver) } catch (_: Exception) {}; super.onDestroy() }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        // Create the bell channel up front so FCM pushes that arrive while the app is closed also ring the bell.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) try {
            val nm = getSystemService(NotificationManager::class.java)
            if (nm.getNotificationChannel("alerts_bell") == null) {
                val bell = Uri.parse("android.resource://$packageName/" + R.raw.bell)
                nm.createNotificationChannel(NotificationChannel("alerts_bell", "Source Easy alerts", NotificationManager.IMPORTANCE_HIGH).apply {
                    setSound(bell, android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION)
                        .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                    enableVibration(true)
                })
            }
        } catch (_: Exception) {}
        notify = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "sourceeasy/notify")
        notify!!.setMethodCallHandler { call, result ->
            when (call.method) {
                "takeLaunchTarget" -> {
                    val t = targetOf(intent)
                    if (t != null) { for (k in listOf("se_conversation_id", "se_lead_id", "conversationId", "leadId")) intent?.removeExtra(k) }
                    result.success(t)
                }
                "startKeepAlive" -> {
                    try { ChatAlertService.start(applicationContext, call.argument<String>("title"), call.argument<String>("body")); result.success(true) }
                    catch (e: Exception) { result.success(false) }
                }
                "stopKeepAlive" -> { try { ChatAlertService.stop(applicationContext) } catch (_: Exception) {}; result.success(null) }
                "requestPermission" -> {
                    if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                        requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7101)
                    }
                    result.success(null)
                }
                "show" -> try {
                    @Suppress("UNCHECKED_CAST")
                    ChatNotifier.show(this, (call.arguments as? Map<String, Any?>) ?: emptyMap())
                    result.success(null)
                } catch (e: Exception) { result.error("notify_failed", e.message, null) }
                "cancel" -> { try { ChatNotifier.cancel(this, call.argument<String>("tag") ?: "") } catch (_: Exception) {}; result.success(null) }
                else -> result.notImplemented()
            }
        }
        installer = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "sourceeasy/installer")
        installer!!.setMethodCallHandler { call, result ->
            when (call.method) {
                "canInstall" -> result.success(
                    Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls())
                "openInstallSettings" -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
                    }
                    result.success(null)
                }
                "install" -> {
                    val f = File(call.argument<String>("path")!!)
                    if (!f.exists() || f.length() == 0L) { result.error("install_failed", "Downloaded file is missing", null); return@setMethodCallHandler }
                    try {
                        installWithSession(f)
                        result.success("session")
                    } catch (e: Exception) {
                        // Fallback: hand the file to the system installer via FileProvider.
                        try {
                            val uri = FileProvider.getUriForFile(this, "$packageName.updates", f)
                            startActivity(Intent(Intent.ACTION_VIEW).apply {
                                setDataAndType(uri, "application/vnd.android.package-archive")
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                            })
                            result.success("view")
                        } catch (e2: Exception) { result.error("install_failed", "${e.message}; ${e2.message}", null) }
                    }
                }
                "saveDownload" -> try {
                    // Android 10+: MediaStore Downloads (no storage permission). Android 7–9: app's own Download dir via FileProvider.
                    val src = File(call.argument<String>("path")!!)
                    val name = call.argument<String>("name") ?: src.name
                    val mime = call.argument<String>("mime") ?: "application/pdf"
                    val uri: Uri = if (Build.VERSION.SDK_INT >= 29) {
                        val v = android.content.ContentValues().apply {
                            put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, name)
                            put(android.provider.MediaStore.MediaColumns.MIME_TYPE, mime)
                            put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS)
                            put(android.provider.MediaStore.MediaColumns.IS_PENDING, 1)
                        }
                        val u = contentResolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, v)!!
                        contentResolver.openOutputStream(u)!!.use { out -> src.inputStream().use { it.copyTo(out) } }
                        v.clear(); v.put(android.provider.MediaStore.MediaColumns.IS_PENDING, 0); contentResolver.update(u, v, null, null)
                        u
                    } else {
                        val dir = getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS)!!; dir.mkdirs()
                        val dst = File(dir, name); src.copyTo(dst, overwrite = true)
                        FileProvider.getUriForFile(this, "$packageName.updates", dst)
                    }
                    result.success(uri.toString())
                } catch (e: Exception) { result.error("save_failed", e.message, null) }
                "openFile" -> try {
                    val raw = call.argument<String>("uri")!!
                    val uri = if (raw.startsWith("/")) FileProvider.getUriForFile(this, "$packageName.updates", File(raw)) else Uri.parse(raw)
                    startActivity(Intent.createChooser(Intent(Intent.ACTION_VIEW).apply {
                        setDataAndType(uri, call.argument<String>("mime") ?: "application/pdf")
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    result.success(true)
                } catch (e: Exception) { result.error("open_failed", e.message, null) }
                "openUrl" -> try {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(call.argument<String>("url"))).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    result.success(true)
                } catch (e: Exception) { result.error("open_failed", e.message, null) }
                else -> result.notImplemented()
            }
        }
    }
}
