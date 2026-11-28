import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../data/repository.dart';

/// Staff member's own availability for the customer support desk.
class ChatPresence {
  const ChatPresence({required this.state, this.away, required this.counts});
  final String state; // available | away | offline
  final String? away; // manual | auto
  final bool counts;
  bool get isAway => state == 'away';
  bool get isAvailable => state == 'available';

  factory ChatPresence.fromJson(Map<String, dynamic> m) => ChatPresence(
        state: (m['state'] as String?) ?? 'offline',
        away: m['away'] as String?,
        counts: m['counts'] == true,
      );
}

/// Keeps the support desk presence fresh while the staff app is in the foreground
/// (the notifications SSE stream already marks the user connected; this adds
/// Available/Away and idle → auto-away, matching the web app).
class Presence extends ChangeNotifier {
  Presence({
    required Future<Map<String, dynamic>> Function({required bool active}) beat,
    required Future<Map<String, dynamic>> Function(String status) setStatus,
    this.readIdle,
    this.writeIdle,
    this.beatEvery = const Duration(seconds: 45),
    this.listenToPointers = true,
    DateTime Function()? clock,
  })  : _beatFn = beat,
        _setStatus = setStatus,
        _clock = clock ?? DateTime.now;

  factory Presence.of(
    SourceEasyRepository repo, {
    FlutterSecureStorage? storage,
    Duration beatEvery = const Duration(seconds: 45),
    bool listenToPointers = true,
    DateTime Function()? clock,
  }) =>
      Presence(
        beat: ({required bool active}) => repo.chatPresenceBeat(active: active),
        setStatus: repo.setChatPresence,
        readIdle: storage == null
            ? null
            : () async {
                try {
                  return int.tryParse(await storage.read(key: idleKey) ?? '');
                } catch (_) {
                  return null;
                }
              },
        writeIdle: storage == null
            ? null
            : (n) async {
                try {
                  await storage.write(key: idleKey, value: '$n');
                } catch (_) {}
              },
        beatEvery: beatEvery,
        listenToPointers: listenToPointers,
        clock: clock,
      );

  static const idleKey = 'presence.idleMin';
  static const idleChoices = [0, 5, 15, 30];
  static const defaultIdle = 15;

  final Future<Map<String, dynamic>> Function({required bool active}) _beatFn;
  final Future<Map<String, dynamic>> Function(String status) _setStatus;
  final Future<int?> Function()? readIdle;
  final Future<void> Function(int minutes)? writeIdle;
  final Duration beatEvery;
  final bool listenToPointers;
  final DateTime Function() _clock;

  ChatPresence? state;
  int idleMinutes = defaultIdle;
  bool get running => _running;

  bool _running = false;
  bool _foreground = true;
  bool _busy = false;
  DateTime _lastActive = DateTime.now();
  Timer? _timer;
  Timer? _idleTimer;
  bool _pointerHooked = false;

  DateTime get lastActive => _lastActive;
  bool get foreground => _foreground;

  Future<void> start() async {
    if (_running) return;
    _running = true;
    _foreground = true;
    _lastActive = _clock();
    if (readIdle != null) {
      final v = await readIdle!();
      if (v != null && idleChoices.contains(v)) idleMinutes = v;
    }
    if (listenToPointers && !_pointerHooked) {
      GestureBinding.instance.pointerRouter.addGlobalRoute(_onPointer);
      _pointerHooked = true;
    }
    _timer = Timer.periodic(beatEvery, (_) => unawaited(_beat()));
    await _beat();
  }

  void stop() {
    _running = false;
    _timer?.cancel();
    _idleTimer?.cancel();
    _timer = null;
    _idleTimer = null;
    if (_pointerHooked) {
      GestureBinding.instance.pointerRouter.removeGlobalRoute(_onPointer);
      _pointerHooked = false;
    }
  }

  @override
  void dispose() {
    stop();
    super.dispose();
  }

  void bump() => _lastActive = _clock();

  @visibleForTesting
  void debugApply(ChatPresence next) {
    state = next;
    notifyListeners();
  }


  void setForeground(bool fg) {
    _foreground = fg;
    _idleTimer?.cancel();
    _idleTimer = null;
    if (fg) {
      bump();
      if (_running) unawaited(_beat());
    } else if (_running && idleMinutes > 0) {
      _idleTimer = Timer(Duration(minutes: idleMinutes), () => unawaited(_beat()));
    }
  }

  Future<void> setIdleMinutes(int minutes) async {
    if (!idleChoices.contains(minutes)) return;
    idleMinutes = minutes;
    await writeIdle?.call(minutes);
    notifyListeners();
    if (_running) unawaited(_beat());
  }

  Future<void> setStatus(String status) async {
    if (status != 'available' && status != 'away') return;
    bump();
    try {
      state = ChatPresence.fromJson(await _setStatus(status));
      notifyListeners();
    } catch (_) {/* keep last */}
  }

  void _onPointer(PointerEvent e) {
    if (e is PointerDownEvent) bump();
  }

  bool get _isActive {
    if (idleMinutes == 0) return _foreground;
    return _clock().difference(_lastActive) < Duration(minutes: idleMinutes);
  }

  Future<void> _beat() async {
    if (!_running || _busy) return;
    // Periodic beats only while in the foreground. A one-shot timer covers auto-away after background idle.
    // Auto-away Off: stay quiet in the background (the live stream still keeps the connection).
    if (!_foreground && (idleMinutes == 0 || _isActive)) return;
    _busy = true;
    try {
      state = ChatPresence.fromJson(await _beatFn(active: _isActive));
      notifyListeners();
    } catch (_) {/* server TTL expires the connection if we can't reach it */}
    finally {
      _busy = false;
    }
  }
}
