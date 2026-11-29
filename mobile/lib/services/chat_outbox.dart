import 'dart:async';

import 'package:flutter/foundation.dart';

import '../data/api/server_client.dart';
import '../data/repository.dart';

enum OutboxState { sending, failed, sent }

/// One reply typed in the app that has not reached the server yet (or just did).
class OutboxItem {
  OutboxItem({required this.localId, required this.conversationId, required this.content, this.internal = false, this.paths = const [],
      DateTime? createdAt, this.state = OutboxState.sending, this.error, this.attempts = 0})
      : createdAt = createdAt ?? DateTime.now();
  final String localId, conversationId, content;
  final bool internal;
  final List<String> paths;
  final DateTime createdAt;
  OutboxState state;
  String? error;
  int attempts;
  /// Set when the server rejected it (no automatic retry; the user can tap retry or discard).
  bool rejected = false;

  Map<String, dynamic> toJson() => {'localId': localId, 'conversationId': conversationId, 'content': content, 'internal': internal, 'paths': paths,
        'createdAt': createdAt.toIso8601String(), 'attempts': attempts};
  static OutboxItem fromJson(Map<String, dynamic> j) => OutboxItem(localId: '${j['localId']}', conversationId: '${j['conversationId']}', content: '${j['content'] ?? ''}',
      internal: j['internal'] == true, paths: ((j['paths'] as List?) ?? const []).map((e) => '$e').toList(), createdAt: DateTime.tryParse('${j['createdAt']}'),
      state: OutboxState.failed, attempts: (j['attempts'] as num?)?.toInt() ?? 0);
}

/// Offline send queue for chat replies: each reply shows "sending", then "sent" or "failed". Network failures are retried
/// automatically (every [retryEvery] and when [kick] is called, e.g. on reconnect); server rejections wait for a manual retry.
/// Unsent replies are kept on the device (local store) so they survive an app restart.
class ChatOutbox extends ChangeNotifier {
  ChatOutbox(this._repo, {this.retryEvery = const Duration(seconds: 15)});
  static ChatOutbox? instance;
  SourceEasyRepository Function() _repo;
  final Duration retryEvery;
  final List<OutboxItem> items = [];
  Timer? _t;
  bool _loaded = false, _running = false;
  int _seq = 0;
  static const _cacheKey = 'chat_outbox_v1';

  set repo(SourceEasyRepository Function() r) => _repo = r;

  List<OutboxItem> forConversation(String id) => items.where((i) => i.conversationId == id && i.state != OutboxState.sent).toList();
  int get pendingCount => items.where((i) => i.state != OutboxState.sent).length;

  Future<void> start() async {
    if (!_loaded) {
      _loaded = true;
      try {
        final saved = await _repo().store.getCache(_cacheKey);
        if (saved is List) {
          for (final e in saved.whereType<Map>()) {
            final it = OutboxItem.fromJson(Map<String, dynamic>.from(e));
            if (!items.any((x) => x.localId == it.localId)) items.add(it);
          }
        }
      } catch (_) {/* no local store (tests) */}
    }
    _t ??= Timer.periodic(retryEvery, (_) => kick());
    unawaited(kick());
  }

  void stop() { _t?.cancel(); _t = null; }

  /// Queue a reply and try to send it now. Returns the item (its state updates as it goes).
  Future<OutboxItem> send(String conversationId, String content, {bool internal = false, List<String> paths = const []}) async {
    final it = OutboxItem(localId: 'local-${DateTime.now().microsecondsSinceEpoch}-${_seq++}', conversationId: conversationId, content: content, internal: internal, paths: paths);
    items.add(it);
    notifyListeners();
    await _attempt(it);
    return it;
  }

  Future<void> retry(OutboxItem it) async { it.rejected = false; await _attempt(it); }

  void discard(OutboxItem it) { items.remove(it); _persist(); notifyListeners(); }

  /// Retries every unsent reply that failed for network reasons.
  Future<void> kick() async {
    if (_running) return;
    _running = true;
    try {
      for (final it in items.where((i) => i.state == OutboxState.failed && !i.rejected).toList()) {
        await _attempt(it);
        if (it.state == OutboxState.failed && !it.rejected) break; // still offline: stop for now
      }
    } finally { _running = false; }
  }

  Future<void> _attempt(OutboxItem it) async {
    it.state = OutboxState.sending; it.error = null; it.attempts++;
    notifyListeners();
    try {
      final repo = _repo();
      if (it.paths.isNotEmpty) {
        await repo.sendSupportFiles(it.conversationId, it.content, it.paths, internal: it.internal);
      } else {
        await repo.sendSupportReply(it.conversationId, it.content, internal: it.internal);
      }
      it.state = OutboxState.sent; // the chat refresh now shows the real message (with its delivered tick)
      items.remove(it);
    } on OfflineException catch (e) {
      it.state = OutboxState.failed; it.error = '$e';
    } on ApiException catch (e) {
      it.state = OutboxState.failed; it.error = e.message; it.rejected = true;
    } catch (e) {
      it.state = OutboxState.failed; it.error = '$e';
    }
    _persist();
    notifyListeners();
  }

  void _persist() {
    final unsent = items.where((i) => i.state != OutboxState.sent).map((i) => i.toJson()).toList();
    unawaited(Future(() => _repo().store.putCache(_cacheKey, unsent)).catchError((_) {}));
  }

  @override
  void dispose() { stop(); super.dispose(); }
}
