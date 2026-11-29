import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:provider/provider.dart';
import 'package:source_easy/core/roles.dart';
import 'package:source_easy/data/api/server_client.dart';
import 'package:source_easy/data/models/models.dart';
import 'package:source_easy/data/offline/offline_queue.dart';
import 'package:source_easy/data/repository.dart';
import 'package:source_easy/l10n/gen/app_localizations.dart';
import 'package:source_easy/services/notifications.dart';
import 'package:source_easy/services/session.dart';
import 'package:source_easy/ui/screens/conversation_screen.dart';
import 'package:source_easy/ui/screens/notifications_screen.dart';
import 'package:sqflite/sqflite.dart';

class _NoDb implements Database {
  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

/// Shape of GET /api/chat/conversations/:id for a website support chat (server presentSupport).
Map<String, dynamic> _conv(List<Map<String, dynamic>> msgs) => {
      'id': 'c1', 'kind': 'CUSTOMER_SUPPORT', 'channel': 'CHAT', 'leadId': null, 'leadRef': 'TEST Guest', 'product': 'Brass valves',
      'guestName': 'TEST Guest', 'guestEmail': 'guest@example.test', 'guestPhone': null, 'sourceSite': 'fortune_engineering',
      'assignedTo': null, 'assignedToName': null, 'canConvert': true, 'messages': msgs,
    };

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('chat notifications without a lead parse (leadId null) and carry the conversation', () {
    final n = AppNotification.fromJson({'id': 'n1', 'leadId': null, 'leadRef': 'Support', 'kind': 'CHAT_MESSAGE', 'byName': 'Guest', 'detail': 'Hi', 'conversationId': 'c1'});
    expect(n.leadId, isNull);
    expect(n.conversationId, 'c1');
    expect(n.isChat, isTrue);
    expect(AppNotification.fromJson({'id': 'n2', 'leadId': 'L1', 'kind': 'ASSIGNED'}).isChat, isFalse);
  });

  test('a new website chat raises a system notification that deep-links to the conversation', () async {
    final shown = <Map>[];
    const ch = MethodChannel('sourceeasy/notify');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(ch, (c) async {
      if (c.method == 'show') shown.add(c.arguments as Map);
      return null;
    });
    var items = <Map<String, dynamic>>[];
    final mock = MockClient((req) async => http.Response(jsonEncode({'data': items, 'unread': items.length}), 200));
    final repo = SourceEasyRepository(api: ServerClient(baseUrl: 'http://x', httpClient: mock), store: LocalStore(_NoDb()), perms: Permissions(Role.indiaStaff));
    final nc = NotificationCenter(repo, live: false)..describe = ((n) => '${n.byName}: ${n.detail}')..chatTitle = 'Source Easy chat';
    await nc.poll();
    items = [{'id': 'n9', 'leadId': null, 'leadRef': 'Support', 'kind': 'CHAT_MESSAGE', 'byName': 'TEST Guest', 'detail': 'Need 500 valves', 'conversationId': 'c1', 'read': false}];
    await nc.poll();
    expect(shown.length, 1);
    expect(shown.single['conversationId'], 'c1');
    expect(shown.single['notificationId'], 'n9');
    expect(shown.single.containsKey('leadId'), isFalse);
    expect(shown.single['title'], 'Source Easy chat');
    expect(shown.single['body'], 'TEST Guest: Need 500 valves');
    final opened = <Map<String, String?>>[];
    nc.onOpen = opened.add;
    nc.start();
    await TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.handlePlatformMessage('sourceeasy/notify',
        const StandardMethodCodec().encodeMethodCall(const MethodCall('openTarget', {'conversationId': 'c1', 'kind': 'CHAT_MESSAGE'})), (_) {});
    expect(opened.single['conversationId'], 'c1');
    nc.stop();
    expect(notifTarget(AppNotification(id: 'x', kind: 'CHAT_MESSAGE', conversationId: 'c1')), isA<ConversationScreen>());
  });

  test('support desk is India / Marketplace / super admin with chat, never China or suppliers', () {
    expect(const Permissions(Role.indiaStaff).canSupportDesk, isTrue);
    expect(const Permissions(Role.marketplaceTeam).canSupportDesk, isTrue);
    expect(const Permissions(Role.superAdmin).canSupportDesk, isTrue);
    expect(const Permissions(Role.chinaStaff).canSupportDesk, isFalse);
    expect(const Permissions(Role.chinaAdmin).canSupportDesk, isFalse);
    expect(const Permissions(Role.supplier).canSupportDesk, isFalse);
    expect(const Permissions(Role.indiaStaff, {'leads.view'}).canSupportDesk, isFalse);
  });

  testWidgets('a website chat opens from its notification and staff can reply in the app', (t) async {
    final msgs = <Map<String, dynamic>>[
      {'id': 'm1', 'content': 'Hello, I need 500 brass valves', 'senderName': 'TEST Guest', 'authorKind': 'guest', 'visibility': 'customer', 'at': '2026-11-29T05:00:00Z', 'attachments': []},
    ];
    final posts = <String, Map<String, dynamic>>{};
    final mock = MockClient((req) async {
      final path = req.url.path;
      if (req.method == 'POST') {
        final b = req.body.isEmpty ? <String, dynamic>{} : (jsonDecode(req.body) as Map).cast<String, dynamic>();
        posts[path] = b;
        if (path.endsWith('/messages')) {
          msgs.add({'id': 'm${msgs.length + 1}', 'content': b['content'], 'senderName': 'Me', 'authorKind': 'staff',
            'visibility': b['internal'] == true ? 'staff_only' : 'customer', 'at': '2026-11-29T05:01:00Z', 'attachments': []});
          return http.Response(jsonEncode({'data': msgs.last}), 201);
        }
        return http.Response('{"ok":true}', 200);
      }
      if (path == '/api/chat/conversations/c1') return http.Response(jsonEncode({'data': _conv(msgs)}), 200);
      return http.Response('{"error":"not found"}', 404);
    });
    final s = Session()..role = Role.indiaStaff..debugRepo = SourceEasyRepository(api: ServerClient(baseUrl: 'http://x', httpClient: mock), store: LocalStore(_NoDb()), perms: const Permissions(Role.indiaStaff));
    await t.pumpWidget(ChangeNotifierProvider.value(value: s, child: MaterialApp(
      supportedLocales: AppLocalizations.supportedLocales,
      localizationsDelegates: const [AppLocalizations.delegate, GlobalMaterialLocalizations.delegate, GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
      home: notifTarget(AppNotification(id: 'n9', kind: 'CHAT_MESSAGE', conversationId: 'c1')),
    )));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('support-chat-screen')), findsOneWidget);
    expect(find.text('TEST Guest'), findsWidgets);
    expect(find.textContaining('Fortune Engineering'), findsOneWidget);
    expect(find.text('Hello, I need 500 brass valves'), findsOneWidget);
    expect(posts.containsKey('/api/chat/conversations/c1/read'), isTrue);
    await t.enterText(find.byKey(const Key('support-input')), 'Hi! We can supply that.');
    await t.tap(find.byKey(const Key('support-send')));
    await t.pumpAndSettle();
    expect(posts['/api/chat/conversations/c1/messages'], {'content': 'Hi! We can supply that.'});
    expect(find.text('Hi! We can supply that.'), findsOneWidget);
    await t.tap(find.byKey(const Key('support-internal-toggle')));
    await t.enterText(find.byKey(const Key('support-input')), 'Check stock first');
    await t.tap(find.byKey(const Key('support-send')));
    await t.pumpAndSettle();
    expect(posts['/api/chat/conversations/c1/messages'], {'content': 'Check stock first', 'internal': true});
    expect(find.textContaining('Internal note'), findsWidgets);
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 1));
  });
}
