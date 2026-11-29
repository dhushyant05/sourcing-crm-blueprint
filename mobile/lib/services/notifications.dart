import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import '../data/models/models.dart';
import '../data/repository.dart';

/// Real-time notifications while the app is in the foreground: an SSE stream from the server, with a
/// 15 s poll as the fallback. New items update the badge and raise a system notification with the bell sound.
/// Keeps running while the app is backgrounded. Without FCM, support-desk staff also run a small Android foreground
/// service ([startKeepAlive]) so the process, and this stream, survive after the app leaves the screen.
/// Tapping a system notification opens its chat / lead via [onOpen].
class NotificationCenter extends ChangeNotifier {
  NotificationCenter(this._repo, {this.interval = const Duration(seconds: 15), this.live = true, MethodChannel? channel})
      : _ch = channel ?? const MethodChannel('sourceeasy/notify');
  final SourceEasyRepository _repo;
  final Duration interval;
  final bool live;
  StreamSubscription? _sub;
  bool _running = false;
  int _backoff = 2;
  final MethodChannel _ch;
  Timer? _t;
  Set<String>? _seen;
  List<AppNotification> items = [];
  int unread = 0;
  /// Builds the system-notification text (localised by the caller).
  String Function(AppNotification)? describe;
  String title = 'Source Easy';
  /// Title for chat-message alerts (e.g. "New chat message").
  String? chatTitle;
  /// Live data changes from the stream (e.g. {type:'perms', id}).
  void Function(Map<String, dynamic>)? onChange;
  /// A system notification was tapped: {conversationId?, leadId?, kind?, notificationId?}.
  void Function(Map<String, String?> target)? onOpen;
  bool _handler = false;
  bool keepAlive = false;
  /// Firebase push is active on this phone (then the keep-alive service is not needed).
  bool fcmActive = false;

  void _listenTaps() {
    if (_handler) return;
    _handler = true;
    _ch.setMethodCallHandler((call) async {
      if (call.method == 'openTarget' && call.arguments is Map) _open(Map<String, dynamic>.from(call.arguments as Map));
      if (call.method == 'notifAction' && call.arguments is Map) return _notifAction(Map<String, dynamic>.from(call.arguments as Map));
      return null;
    });
  }

  void _open(Map<String, dynamic> m) {
    final t = m.map((k, v) => MapEntry(k, v?.toString()));
    final nid = t['notificationId'];
    if (nid != null && nid.isNotEmpty) unawaited(markRead(nid));
    onOpen?.call(t);
  }

  /// The notification that cold-started the app, if any (opened once).
  Future<void> openLaunchTarget() async {
    _listenTaps();
    try {
      final r = await _ch.invokeMethod('takeLaunchTarget');
      if (r is Map) _open(Map<String, dynamic>.from(r));
    } catch (_) {}
  }

  /// Android foreground "listening" service: keeps alerts coming while the app is in the background (no FCM).
  Future<void> startKeepAlive({required String title, required String body}) async {
    try { keepAlive = (await _ch.invokeMethod('startKeepAlive', {'title': title, 'body': body})) == true; } catch (_) { keepAlive = false; }
  }

  Future<void> stopKeepAlive() async {
    keepAlive = false;
    try { await _ch.invokeMethod('stopKeepAlive'); } catch (_) {}
  }

  void start() {
    _listenTaps();
    if (_running && _sub != null) { poll(); return; } // already live (e.g. resumed from background)
    _t?.cancel();
    _t = Timer.periodic(interval, (_) => poll());
    _running = true;
    poll();
    if (live) _connect();
  }

  void _connect() {
    _sub?.cancel();
    if (!_running) return;
    final opened = DateTime.now();
    _sub = _repo.notificationStream().listen((e) {
      _backoff = 2;
      if (e.change != null) { onChange?.call(e.change!); return; }
      unread = e.unread ?? unread;
      final n = e.item;
      if (n != null && !(_seen?.contains(n.id) ?? false)) {
        (_seen ??= {}).add(n.id);
        items = [n, ...items.where((x) => x.id != n.id)].take(50).toList();
        _alert(n);
      }
      notifyListeners();
    }, onError: (_) => _retry(opened), onDone: () => _retry(opened), cancelOnError: true);
  }

  void _retry(DateTime opened) {
    if (!_running) return;
    if (DateTime.now().difference(opened).inSeconds > 30) _backoff = 2;
    final d = _backoff; _backoff = (_backoff * 2).clamp(2, 30);
    Timer(Duration(seconds: d), () { if (_running) { poll(); _connect(); } });
  }

  /// Android notification tag: one alert per conversation (FCM pushes use the same tag, so they replace each other).
  static String tagOf(AppNotification n) => n.conversationId != null && n.conversationId!.isNotEmpty ? 'se-chat-${n.conversationId}' : 'se-${n.id}';

  /// Removes the conversation's alert (e.g. when the chat is opened).
  static Future<void> cancelChatAlert(String conversationId, {MethodChannel channel = const MethodChannel('sourceeasy/notify')}) async {
    try { await channel.invokeMethod('cancel', {'tag': 'se-chat-$conversationId'}); } catch (_) {}
  }

  /// Quick reply / mark read from the notification. Returns true when done (or queued offline).
  Future<bool> Function(String conversationId, String text)? onQuickReply;

  Future<bool> _notifAction(Map<String, dynamic> m) async {
    final cid = m['conversationId']?.toString();
    if (cid == null || cid.isEmpty) return false;
    final ids = items.where((n) => n.conversationId == cid && !n.read).map((n) => n.id).toList();
    if (m['notificationId'] != null && !ids.contains('${m['notificationId']}')) ids.add('${m['notificationId']}');
    var ok = true;
    if (m['action'] == 'reply') {
      final text = '${m['text'] ?? ''}'.trim();
      if (text.isEmpty) return false;
      ok = await (onQuickReply?.call(cid, text) ?? Future.value(false));
    }
    if (!ok) return false;
    try { await _repo.markConversationRead(cid); } catch (_) {}
    for (final id in ids) { try { await _repo.markNotificationRead(id); } catch (_) {} }
    await poll();
    return true;
  }

  Future<void> _alert(AppNotification n) async {
    try {
      await _ch.invokeMethod('show', {
        'tag': tagOf(n), 'line': describe?.call(n) ?? (n.leadRef ?? ''), 'canReply': n.isChat,
        'id': n.id.hashCode & 0x7fffffff, 'title': n.isChat ? (chatTitle ?? title) : title, 'body': describe?.call(n) ?? (n.leadRef ?? ''), 'channel': title,
        'notificationId': n.id, 'kind': n.kind,
        if (n.conversationId != null) 'conversationId': n.conversationId,
        if (n.leadId != null) 'leadId': n.leadId,
      });
    } catch (_) {}
  }

  void stop() { _running = false; _t?.cancel(); _t = null; _sub?.cancel(); _sub = null; }

  Future<void> requestPermission() async { try { await _ch.invokeMethod('requestPermission'); } catch (_) {} }

  Future<void> poll() async {
    try {
      final r = await _repo.notifications();
      final fresh = _seen == null ? const <AppNotification>[] : r.items.where((n) => !n.read && !_seen!.contains(n.id)).toList();
      _seen = {...?_seen, ...r.items.map((n) => n.id)};
      items = r.items; unread = r.unread;
      notifyListeners();
      for (final n in fresh.take(3)) { await _alert(n); }
    } catch (_) {/* offline: keep last state */}
  }

  Future<void> markRead([String? id]) async {
    try { await _repo.markNotificationRead(id); } catch (_) {}
    await poll();
  }

  @override
  void dispose() { stop(); super.dispose(); }
}
