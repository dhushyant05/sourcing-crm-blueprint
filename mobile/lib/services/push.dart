// ignore_for_file: deprecated_member_use
import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';

/// Firebase Cloud Messaging, configured at runtime: the super admin pastes the Firebase keys in Settings and the app reads
/// the public client identifiers from GET /api/push/config (no google-services.json or rebuild needed). Until then — or
/// without Google Play services — init returns null and the app keeps its live stream + background keep-alive service.
/// Foreground messages are ignored because the live stream already raises the same alert (same per-chat tag).
class Push {
  static String? token;
  static bool _ready = false;
  static String? _appId;
  static StreamSubscription<String>? _sub;

  /// [config] returns {enabled, apiKey, appId, projectId, messagingSenderId}. [register] is called with each new token.
  static Future<String?> init(Future<void> Function(String token) register, {Future<Map<String, dynamic>> Function()? config}) async {
    try {
      if (!_ready) {
        final c = config == null ? null : await config();
        if (c != null && c['enabled'] == true) {
          await Firebase.initializeApp(options: FirebaseOptions(
            apiKey: '${c['apiKey']}', appId: '${c['appId']}', messagingSenderId: '${c['messagingSenderId']}', projectId: '${c['projectId']}'));
          _appId = '${c['appId']}';
        } else if (config != null) {
          return null; // not configured on the server yet
        } else {
          await Firebase.initializeApp(); // legacy: google-services.json baked into the build
        }
        _ready = true;
      }
      final m = FirebaseMessaging.instance;
      await m.requestPermission();
      token = await m.getToken();
      if (token != null) await register(token!);
      await _sub?.cancel();
      _sub = m.onTokenRefresh.listen((t) { token = t; unawaited(register(t).catchError((_) {})); });
      return token;
    } catch (_) {
      return null; // not configured, or no Play services
    }
  }

  static String? get appId => _appId;
  static Future<void> stop() async { await _sub?.cancel(); _sub = null; }
}
