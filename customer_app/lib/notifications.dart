import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'api.dart';
import 'push.dart';

/// Shows a phone notification for an in-app alert (Android channel "customer_alerts_v2"); faked in tests.
abstract class LocalNotifier {
  Future<void> show(String title, String body, NotifTarget? target);
  /// The target of the local notification the customer tapped to open the app (taken once).
  Future<NotifTarget?> takeTapped();
}

class NativeLocalNotifier implements LocalNotifier {
  static const _ch = MethodChannel('sourceeasy.customer/notify');
  @override
  Future<void> show(String title, String body, NotifTarget? target) async {
    try { await _ch.invokeMethod('show', {'title': title, 'body': body, if (target != null) 'target': target.encode()}); } catch (_) {}
  }
  @override
  Future<NotifTarget?> takeTapped() async {
    try { return NotifTarget.decode(await _ch.invokeMethod<String>('takeTarget')); } catch (_) { return null; }
  }
}

/// The customer's notification centre: the server's in-app inbox (always on — it does not need email or Firebase),
/// an unread count for the Inbox badge, and a phone notification for each new alert while the app is running
/// (skipped when Firebase push is registered, which already draws them). Already-alerted ids are remembered so an
/// alert never rings twice, and the backlog present at sign-in never rings.
class NotificationCenter extends ChangeNotifier {
  NotificationCenter(this.api, {this.store, this.local, this.pushActive, this.suppress});
  final PortalApi api;
  final KeyValue? store;
  final LocalNotifier? local;
  /// True when Firebase push is registered (then the system already shows the alerts).
  final bool Function()? pushActive;
  /// True for an alert the customer is already looking at (their chat screen is open): it is remembered but never rings.
  final bool Function(Json n)? suppress;
  static const _key = 'notif_alerted_v1';

  List<Json> items = [];
  int unread = 0;
  bool loaded = false;
  String? error;
  Timer? _timer;
  bool _busy = false;

  /// Unread support replies (for the chat bubble badge).
  int get supportUnread => items.where((n) => n['read'] != true && n['template'] == 'SUPPORT_REPLY').length;

  /// While the app is open it re-reads every 12 s (the live stream refreshes it instantly; this is the fallback when the stream drops).
  void start({Duration every = const Duration(seconds: 12)}) {
    _timer?.cancel();
    unawaited(refresh());
    _timer = Timer.periodic(every, (_) => refresh());
  }

  /// Re-read every time: the background job (another isolate) also records the alerts it showed.
  Set<String> _mem = {};
  Future<Set<String>> _seen() async {
    final seen = {..._mem};
    try { final s = await store?.read(_key); if (s != null) seen.addAll((jsonDecode(s) as List).map((e) => '$e')); } catch (_) {}
    return seen;
  }

  Future<void> refresh() async {
    if (_busy) return;
    _busy = true;
    try {
      final r = await api.notifications();
      final list = ((r['data'] as List?) ?? []).cast<Json>();
      final first = !loaded;
      final seen = await _seen();
      final fresh = list.where((n) => n['read'] != true && !seen.contains('${n['id']}')).toList();
      items = list; unread = (r['unread'] as num?)?.toInt() ?? list.where((n) => n['read'] != true).length; loaded = true; error = null;
      if (fresh.isNotEmpty || first) {
        // First load after sign-in: remember the backlog without ringing.
        if (!first && local != null && !(pushActive?.call() ?? false)) {
          for (final n in fresh.reversed.where((n) => !(suppress?.call(n) ?? false)).take(3)) {
            final t = n['target'] is Map ? NotifTarget.parse((n['target'] as Map)['kind'], (n['target'] as Map)['id']) : null;
            await local!.show('${n['title'] ?? 'Source Easy'}', '${n['body'] ?? ''}', t);
          }
        }
        seen.addAll(list.map((n) => '${n['id']}'));
        final keep = seen.length > 300 ? seen.skip(seen.length - 300).toSet() : seen;
        _mem = keep;
        try { await store?.write(_key, jsonEncode(keep.toList())); } catch (_) {}
      }
    } on PortalError catch (e) {
      error = e.message;
    } catch (_) {
      error = 'Could not load notifications.';
    } finally {
      _busy = false;
      notifyListeners();
    }
  }

  Future<void> markRead(String id) async {
    final i = items.indexWhere((n) => '${n['id']}' == id);
    if (i >= 0 && items[i]['read'] != true) { items[i] = {...items[i], 'read': true}; unread = (unread - 1).clamp(0, 1 << 30); notifyListeners(); }
    try { await api.readNotification(id); } catch (_) {}
  }

  Future<void> markAll() async {
    items = [for (final n in items) {...n, 'read': true}]; unread = 0; notifyListeners();
    try { await api.readAllNotifications(); } catch (_) {}
  }

  @override
  void dispose() { _timer?.cancel(); super.dispose(); }
}
