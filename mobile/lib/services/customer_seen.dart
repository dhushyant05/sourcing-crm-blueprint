import 'dart:async';

import 'package:flutter/foundation.dart';

import '../data/repository.dart';

/// Is the customer here right now? Only the Customer support desk (India team, Marketplace Team, super admin) can ask: the server
/// answers 404 to China, and then this stays quiet and shows nothing.
class SeenInfo {
  const SeenInfo({required this.online, this.lastSeenAt});
  final bool online;
  final DateTime? lastSeenAt;
}

class CustomerSeen extends ChangeNotifier {
  CustomerSeen(this._fetch, {this.changes, this.every = const Duration(seconds: 30)}) {
    changes?.addListener(_onChange);
  }

  factory CustomerSeen.of(SourceEasyRepository repo, {ValueListenable<Map<String, dynamic>?>? changes}) =>
      CustomerSeen(repo.customerPresence, changes: changes);

  final Future<Map<String, dynamic>> Function(List<String> ids) _fetch;
  final ValueListenable<Map<String, dynamic>?>? changes;
  final Duration every;
  final Map<String, SeenInfo> _m = {};
  List<String> _ids = const [];
  Timer? _timer;
  bool _denied = false, _disposed = false;

  SeenInfo? of(String? customerId) => customerId == null ? null : _m[customerId];

  /// Watch these customers (null / empty ids are ignored). Reads now, then every 30 s, and follows live events.
  void track(Iterable<String?> ids) {
    final next = ids.whereType<String>().where((s) => s.isNotEmpty).toSet().toList()..sort();
    if (listEquals(next, _ids) && _timer != null) return;
    _ids = next;
    _timer?.cancel();
    _timer = null;
    if (_ids.isEmpty || _denied) return;
    _timer = Timer.periodic(every, (_) => unawaited(refresh()));
    unawaited(refresh());
  }

  Future<void> refresh() async {
    if (_ids.isEmpty || _denied || _disposed) return;
    try {
      final r = await _fetch(_ids);
      for (final e in r.entries) {
        final v = e.value;
        if (v is! Map) continue;
        _m[e.key] = SeenInfo(online: v['online'] == true, lastSeenAt: DateTime.tryParse('${v['lastSeenAt'] ?? ''}')?.toLocal());
      }
      if (!_disposed) notifyListeners();
    } catch (e) {
      final msg = '$e';
      if (msg.contains('404') || msg.toLowerCase().contains('not found')) _denied = true; // not allowed: never ask again
    }
  }

  void _onChange() {
    final d = changes?.value;
    if (d == null || d['type'] != 'cpresence') return;
    final id = '${d['customerId']}';
    if (!_ids.contains(id)) return;
    final online = d['online'] == true;
    _m[id] = SeenInfo(online: online, lastSeenAt: online ? _m[id]?.lastSeenAt : DateTime.now());
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _timer?.cancel();
    changes?.removeListener(_onChange);
    super.dispose();
  }
}

String seenText(SeenInfo s, {DateTime? now, bool zh = false}) {
  if (s.online) return zh ? '在线' : 'Online';
  final t = s.lastSeenAt;
  if (t == null) return zh ? '离线' : 'Offline';
  final d = (now ?? DateTime.now()).difference(t);
  String ago;
  if (d.inSeconds < 60) { ago = zh ? '刚刚' : 'just now'; return zh ? '最后在线 $ago' : 'Last seen $ago'; }
  if (d.inMinutes < 60) { ago = zh ? '${d.inMinutes} 分钟前' : '${d.inMinutes} min ago'; }
  else if (d.inHours < 24) { ago = zh ? '${d.inHours} 小时前' : '${d.inHours} h ago'; }
  else { ago = zh ? '${d.inDays} 天前' : '${d.inDays} d ago'; }
  return zh ? '最后在线 $ago' : 'Last seen $ago';
}
