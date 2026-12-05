import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:source_easy_customer/api.dart';
import 'package:source_easy_customer/background_alerts.dart';
import 'package:source_easy_customer/screens/alerts.dart';

import 'fake_server.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  tearDown(() { TestWidgetsFlutterBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('sourceeasy.customer/alert_notify'), null); });
  void phone({required bool allows}) => TestWidgetsFlutterBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('sourceeasy.customer/alert_notify'), (c) async => c.method == 'enabled' ? allows : true);
  Future<PortalApi> api() async {
    final s = FakeServer()..mustChange = false;
    final a = PortalApi(baseUrl: 'https://x.test', client: s.client);
    await a.login('9876543210', 'temp-pass-1');
    return a;
  }

  testWidgets('Alerts settings explain the 15-minute background check and the battery tip; no blocked banner when the phone allows notifications', (t) async {
    phone(allows: true);
    await t.pumpWidget(MaterialApp(home: Scaffold(body: AlertsScreen(api: await api()))));
    await t.pumpAndSettle();
    expect(find.textContaining('within about 15 minutes'), findsOneWidget);
    expect(find.byKey(const Key('bg-tip')), findsOneWidget);
    expect(find.textContaining('Autostart'), findsOneWidget);
    expect(find.byKey(const Key('notif-blocked')), findsNothing);
  });

  testWidgets('shows a "blocked" banner with a shortcut to settings when the phone blocks notifications', (t) async {
    phone(allows: false);
    await t.pumpWidget(MaterialApp(home: Scaffold(body: AlertsScreen(api: await api()))));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('notif-blocked')), findsOneWidget);
    expect(find.text('Open settings'), findsOneWidget);
  });

  test('permission is asked at most once', () async {
    final p = NotificationPermission(MemoryKeyValue());
    expect(await p.alreadyAsked(), isFalse);
    await p.markAsked();
    expect(await p.alreadyAsked(), isTrue);
  });
}
