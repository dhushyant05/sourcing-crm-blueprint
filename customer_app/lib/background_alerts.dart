import 'dart:async';
import 'dart:convert';
import 'dart:ui' show DartPluginRegistrant;

import 'package:flutter/foundation.dart' show kReleaseMode;
import 'package:flutter/services.dart' show MethodChannel;
import 'package:flutter/widgets.dart';
import 'package:se_alert_notify/se_alert_notify.dart';
import 'package:workmanager/workmanager.dart';

import 'api.dart';
import 'notifications.dart';
import 'push.dart';
import 'secure_store.dart';

/// Phone alerts while the app is closed, without Firebase: Android WorkManager wakes the app about every 15 minutes
/// (its minimum) while the phone is online, asks the server "anything new for me?" with the customer's own session token
/// and shows a notification for each new alert. Everything here is in plain Dart so the rules are unit-tested.
const bgUniqueName = 'se-customer-alerts';
const bgTaskName = 'se-customer-alerts-check';
const bgInterval = Duration(minutes: 15);

/// Store keys (Keystore-encrypted app storage; all cleared on sign-out).
const bgCursorKey = 'bg_alert_cursor_v1';   // server time of the newest alert the phone has been told about
const bgHaltKey = 'bg_alert_halt_v1';       // set when the session ended; the job stays idle until the next sign-in / app start
const bgRenewedKey = 'bg_alert_renewed_v1'; // last time the job refreshed the long-lived session
const bgFcmKey = 'fcm_active_v1';           // '1' while Firebase push is registered (it already draws the alerts)
const bgPermAskedKey = 'notif_perm_asked_v1';
const bgSessionKeys = [bgCursorKey, bgHaltKey, bgRenewedKey, bgFcmKey]; // [bgPermAskedKey] stays: the phone's permission is per app, not per customer
/// Alerts already shown (also used by the in-app [NotificationCenter]), so an alert never rings twice.
const alertedKey = 'notif_alerted_v1';

/// Registers / cancels the periodic job (faked in tests).
abstract class BackgroundScheduler {
  Future<void> register();
  Future<void> cancel();
}

class WorkmanagerScheduler implements BackgroundScheduler {
  static bool _ready = false;
  Future<void> _init() async {
    if (_ready) return;
    await Workmanager().initialize(backgroundAlertsDispatcher);
    _ready = true;
  }

  @override
  Future<void> register() async {
    await _init();
    await Workmanager().registerPeriodicTask(
      bgUniqueName, bgTaskName,
      frequency: bgInterval,
      // Only when online, and not while the battery is critically low: keeps the cost of a wake-up small.
      constraints: Constraints(networkType: NetworkType.connected, requiresBatteryNotLow: true),
      existingWorkPolicy: ExistingPeriodicWorkPolicy.update,
      backoffPolicy: BackoffPolicy.exponential,
      backoffPolicyDelay: const Duration(minutes: 5),
    );
  }

  @override
  Future<void> cancel() async {
    await _init();
    await Workmanager().cancelByUniqueName(bgUniqueName);
  }
}

/// Owns the job's lifecycle for the signed-in customer: start on sign-in / app start, stop on sign-out.
class BackgroundAlerts {
  BackgroundAlerts(this.scheduler, this.store);
  final BackgroundScheduler scheduler;
  final KeyValue store;

  Future<void> start() async {
    try {
      await store.delete(bgHaltKey); // a fresh sign-in / app start re-arms a job that had stopped on an expired session
      await scheduler.register();
    } catch (_) {/* alerts still work in the app; never break sign-in */}
  }

  Future<void> stop() async {
    try { await scheduler.cancel(); } catch (_) {}
    for (final k in bgSessionKeys) { try { await store.delete(k); } catch (_) {} }
  }
}

enum BgOutcome { signedOut, halted, authExpired, skipped, failed, baseline, nothingNew, rang, silenced }

/// One run of the job. Never throws.
class BackgroundAlertCheck {
  BackgroundAlertCheck({required this.store, required this.api, required this.notifier, DateTime Function()? now, this.maxRings = 3, this.renewEvery = const Duration(days: 7)})
      : now = now ?? DateTime.now;
  final KeyValue store;
  final PortalApi api;
  final LocalNotifier notifier;
  final DateTime Function() now;
  final int maxRings;
  final Duration renewEvery;
  /// Called when the session is gone, so the caller can cancel the periodic job.
  Future<void> Function()? onHalt;

  Future<Set<String>> _seen() async {
    try { final s = await store.read(alertedKey); if (s != null) return (jsonDecode(s) as List).map((e) => '$e').toSet(); } catch (_) {}
    return <String>{};
  }

  Future<BgOutcome> run() async {
    try { return await _run(); } catch (_) { return BgOutcome.failed; }
  }

  Future<BgOutcome> _run() async {
    final token = await store.read('portal.token');
    if (token == null) { await onHalt?.call(); return BgOutcome.signedOut; } // logged out
    if (await store.read(bgHaltKey) != null) { await onHalt?.call(); return BgOutcome.halted; }
    api.token = token;
    api.onAuthError = null; // the job never signs the customer out; the app does that when it is opened
    try {
      await _renewIfDue(token);
      final cursor = await store.read(bgCursorKey);
      final d = await api.pollNotifications(since: cursor);
      final next = d['cursor']?.toString();
      final items = ((d['data'] as List?) ?? []).whereType<Map>().map((m) => m.cast<String, dynamic>()).toList();
      if (next == null) return BgOutcome.failed;
      if (cursor == null) { await store.write(bgCursorKey, next); return BgOutcome.baseline; } // first run: remember "now", never ring the backlog
      final seen = await _seen();
      final fresh = items.where((n) => !seen.contains('${n['id']}')).toList().reversed.toList(); // oldest first
      final ring = d['push'] == true && await store.read(bgFcmKey) != '1';
      var rang = false;
      if (ring && fresh.isNotEmpty) {
        final shown = fresh.length > maxRings ? fresh.sublist(fresh.length - maxRings + 1) : fresh;
        for (final n in shown) { await notifier.show('${n['title'] ?? 'Source Easy'}', '${n['body'] ?? ''}', _target(n)); }
        if (fresh.length > shown.length) await notifier.show('Source Easy', '${fresh.length - shown.length} more updates are waiting for you.', null);
        rang = true;
      }
      if (items.isNotEmpty) {
        seen.addAll(items.map((n) => '${n['id']}'));
        final keep = seen.length > 300 ? seen.skip(seen.length - 300).toSet() : seen;
        await store.write(alertedKey, jsonEncode(keep.toList()));
      }
      if (_newer(next, cursor)) await store.write(bgCursorKey, next); // advances even when alerts are switched off, so turning them on never rings old ones
      return rang ? BgOutcome.rang : (items.isNotEmpty ? BgOutcome.silenced : BgOutcome.nothingNew);
    } on PortalError catch (e) {
      if (e.status == 401) { await store.write(bgHaltKey, now().toIso8601String()); await onHalt?.call(); return BgOutcome.authExpired; } // session ended: stop quietly
      return e.status == 403 ? BgOutcome.skipped : BgOutcome.failed; // 403: e.g. password change still pending
    }
  }

  static bool _newer(String a, String b) { final x = DateTime.tryParse(a), y = DateTime.tryParse(b); return x != null && y != null && x.isAfter(y); }

  static NotifTarget? _target(Map<String, dynamic> n) => n['target'] is Map ? NotifTarget.parse((n['target'] as Map)['kind'], (n['target'] as Map)['id']) : null;

  /// The app session lasts 180 days and is renewed whenever the app opens; renewing weekly here keeps it alive for a
  /// customer who relies on the alerts and rarely opens the app. The stored token is replaced only if the app has not changed it meanwhile.
  Future<void> _renewIfDue(String token) async {
    final last = DateTime.tryParse(await store.read(bgRenewedKey) ?? '');
    if (last != null && now().difference(last) < renewEvery) return;
    await api.renew();
    await store.write(bgRenewedKey, now().toIso8601String());
    if (api.token != null && api.token != token && await store.read('portal.token') == token) await store.write('portal.token', api.token!);
  }
}

/// Shows alerts through the plugin that is registered in every engine (including the worker's).
class BackgroundNotifier implements LocalNotifier {
  @override
  Future<bool> show(String title, String body, NotifTarget? target, {int number = 0}) async {
    try { return await SeAlertNotify.show(title: title, body: body, target: target?.encode(), number: number); } catch (_) { return false; }
  }
  @override
  Future<NotifTarget?> takeTapped() async => null;
}

/// WorkManager entry point (runs in its own isolate, possibly with the app closed).
@pragma('vm:entry-point')
void backgroundAlertsDispatcher() {
  Workmanager().executeTask((task, input) async {
    WidgetsFlutterBinding.ensureInitialized();
    DartPluginRegistrant.ensureInitialized();
    final check = BackgroundAlertCheck(
      store: const SecureKeyValue(),
      api: PortalApi(allowInsecure: !kReleaseMode),
      notifier: BackgroundNotifier(),
    )..onHalt = () async { try { await Workmanager().cancelByUniqueName(bgUniqueName); } catch (_) {} };
    await check.run();
    return true; // always succeed: failures are retried at the next period, never with a retry storm
  });
}

/// Notification permission (Android 13+), asked once, politely (the app explains first, then the system dialog).
class NotificationPermission {
  NotificationPermission(this.store);
  final KeyValue store;
  static const _ch = MethodChannel('sourceeasy.customer/notify');
  /// Whether the phone currently lets the app post notifications (true where nothing needs asking).
  static Future<bool> enabled() async { try { return await SeAlertNotify.enabled(); } catch (_) { return true; } }
  /// The system permission dialog (Android 13+; nothing happens on older phones or once the customer chose "Don't allow").
  static Future<void> request() async { try { await _ch.invokeMethod<void>('requestPermission'); } catch (_) {} }
  /// The app's own settings page (notifications, battery, "Autostart" on Xiaomi / Vivo / Oppo).
  static Future<void> openSettings() async { try { await _ch.invokeMethod<bool>('openAppSettings'); } catch (_) {} }
  Future<bool> alreadyAsked() async => await store.read(bgPermAskedKey) != null;
  Future<void> markAsked() => store.write(bgPermAskedKey, '1');
}
