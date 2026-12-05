import 'package:flutter/services.dart';

/// Native alert notifications. Registered in every Flutter engine of the app (the UI's and the background
/// worker's), unlike the Activity-bound channel, so the worker can show an alert while the app is closed.
class SeAlertNotify {
  static const _ch = MethodChannel('sourceeasy.customer/alert_notify');

  /// Shows a phone notification. [target] is the "kind:id" deep link opened when it is tapped.
  /// Returns false when the notification could not be shown (e.g. notifications are switched off).
  static Future<bool> show({required String title, required String body, String? target, int number = 0}) async =>
      (await _ch.invokeMethod<bool>('show', {'title': title, 'body': body, if (target != null) 'target': target, 'number': number})) ?? false;

  /// Whether the phone currently lets this app post notifications.
  static Future<bool> enabled() async => (await _ch.invokeMethod<bool>('enabled')) ?? false;
}
