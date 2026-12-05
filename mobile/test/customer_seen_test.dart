import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:provider/provider.dart';
import 'package:source_easy/core/roles.dart';
import 'package:source_easy/data/api/server_client.dart';
import 'package:source_easy/data/offline/offline_queue.dart';
import 'package:source_easy/data/repository.dart';
import 'package:source_easy/l10n/gen/app_localizations.dart';
import 'package:source_easy/services/customer_seen.dart';
import 'package:source_easy/services/session.dart';
import 'package:source_easy/ui/screens/conversation_screen.dart';
import 'package:sqflite/sqflite.dart';

class _NoDb implements Database {
  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('last-seen wording', () {
    final now = DateTime(2026, 12, 6, 12);
    expect(seenText(const SeenInfo(online: true), now: now), 'Online');
    expect(seenText(const SeenInfo(online: false), now: now), 'Offline');
    expect(seenText(SeenInfo(online: false, lastSeenAt: now.subtract(const Duration(minutes: 5))), now: now), 'Last seen 5 min ago');
    expect(seenText(SeenInfo(online: false, lastSeenAt: now.subtract(const Duration(hours: 3))), now: now), 'Last seen 3 h ago');
    expect(seenText(SeenInfo(online: false, lastSeenAt: now.subtract(const Duration(days: 2))), now: now, zh: true), '最后在线 2 天前');
  });

  test('reads now, follows live events, and stops asking when the server says no (China)', () async {
    var calls = 0;
    var online = false;
    final changes = ValueNotifier<Map<String, dynamic>?>(null);
    final seen = CustomerSeen((ids) async {
      calls++;
      expect(ids, ['c1']);
      return {'c1': {'online': online, 'lastSeenAt': '2026-12-06T05:00:00Z'}};
    }, changes: changes, every: const Duration(milliseconds: 40));
    seen.track(['c1', null, '']);
    await Future<void>.delayed(const Duration(milliseconds: 10));
    expect(seen.of('c1')?.online, isFalse);
    expect(seen.of('c1')?.lastSeenAt, isNotNull);
    changes.value = {'type': 'cpresence', 'customerId': 'c1', 'online': true};   // live event: no waiting for the next read
    expect(seen.of('c1')?.online, isTrue);
    changes.value = {'type': 'cpresence', 'customerId': 'other', 'online': true}; // someone we are not watching
    expect(seen.of('other'), isNull);
    online = true;
    await Future<void>.delayed(const Duration(milliseconds: 100));
    expect(calls, greaterThan(1));                                                  // periodic refresh
    seen.dispose();

    var denied = 0;
    final china = CustomerSeen((ids) async { denied++; throw ApiException('Not found', statusCode: 404); }, every: const Duration(milliseconds: 20));
    china.track(['c1']);
    await Future<void>.delayed(const Duration(milliseconds: 120));
    expect(denied, 1);
    expect(china.of('c1'), isNull);
    china.dispose();
  });

  testWidgets('support conversation header shows the customer Online, then Last seen when they leave', (t) async {
    var online = true;
    final mock = MockClient((req) async {
      final path = req.url.path;
      if (path == '/api/chat/customer-presence') {
        expect(req.url.queryParameters['ids'], 'cust1');
        return http.Response(jsonEncode({'data': {'cust1': {'online': online, 'lastSeenAt': DateTime.now().toUtc().subtract(const Duration(minutes: 5)).toIso8601String()}}}), 200);
      }
      if (path == '/api/chat/conversations/c1') {
        return http.Response(jsonEncode({'data': {
          'id': 'c1', 'kind': 'CUSTOMER_SUPPORT', 'channel': 'CHAT', 'leadId': null, 'leadRef': 'Asha', 'product': null, 'customerId': 'cust1',
          'guestName': 'Asha', 'guestEmail': null, 'guestPhone': null, 'sourceSite': 'sourceeasy', 'assignedTo': null, 'assignedToName': null,
          'canConvert': true, 'messages': <Map<String, dynamic>>[],
        }}), 200);
      }
      if (path == '/api/chat/canned') return http.Response(jsonEncode({'data': []}), 200);
      return http.Response('{"data":{"ok":true}}', 200);
    });
    final s = Session()..role = Role.indiaStaff..userId = 'me1'..debugRepo = SourceEasyRepository(api: ServerClient(baseUrl: 'http://x', httpClient: mock), store: LocalStore(_NoDb()), perms: Permissions(Role.indiaStaff));
    await t.binding.setSurfaceSize(const Size(420, 900));
    await t.pumpWidget(ChangeNotifierProvider.value(value: s, child: MaterialApp(
      supportedLocales: AppLocalizations.supportedLocales,
      localizationsDelegates: const [AppLocalizations.delegate, GlobalMaterialLocalizations.delegate, GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
      home: const SupportChatScreen(conversationId: 'c1', pollEvery: Duration(hours: 1)),
    )));
    await t.pumpAndSettle();
    expect(find.descendant(of: find.byKey(const Key('customer-seen')), matching: find.text('Online')), findsOneWidget);
    online = false;
    s.onServerChange({'type': 'cpresence', 'customerId': 'cust1', 'online': false});  // pushed by the live stream
    await t.pumpAndSettle();
    expect(find.descendant(of: find.byKey(const Key('customer-seen')), matching: find.textContaining('Last seen')), findsOneWidget);
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 1));
  });
}
