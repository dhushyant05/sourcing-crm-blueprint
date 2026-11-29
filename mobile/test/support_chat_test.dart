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
import 'package:source_easy/services/chat_outbox.dart';
import 'package:source_easy/services/push.dart';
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

  testWidgets('visitor header: site tag, waiting time, claim, mute, canned reply, convert to lead', (t) async {
    final conv = {..._conv([
      {'id': 'm1', 'content': 'Need valves', 'senderName': 'TEST Guest', 'authorKind': 'guest', 'visibility': 'customer', 'at': '2026-11-29T05:00:00Z', 'attachments': []},
    ]), 'waitingSince': DateTime.now().toUtc().subtract(const Duration(minutes: 12)).toIso8601String(), 'muted': false};
    final posts = <String, Map<String, dynamic>>{};
    final mock = MockClient((req) async {
      final path = req.url.path;
      if (req.method == 'POST') {
        final b = req.body.isEmpty ? <String, dynamic>{} : (jsonDecode(req.body) as Map).cast<String, dynamic>();
        posts[path] = b;
        if (path.endsWith('/claim')) { conv['assignedTo'] = 'me1'; conv['assignedToName'] = 'Me'; return http.Response(jsonEncode({'data': conv}), 200); }
        if (path.endsWith('/mute')) { conv['muted'] = b['muted']; return http.Response(jsonEncode({'data': {'muted': b['muted']}}), 200); }
        if (path.endsWith('/convert-lead')) { conv['canConvert'] = false; conv['convertedLeadId'] = 'L9'; conv['convertedLeadRef'] = 'SE-0099'; return http.Response(jsonEncode({'data': {'leadId': 'L9', 'leadRef': 'SE-0099'}}), 200); }
        return http.Response('{"data":{"ok":true}}', 200);
      }
      if (path == '/api/chat/canned') return http.Response(jsonEncode({'data': [{'id': 'k1', 'title': 'Greeting', 'body': 'Thanks for contacting Source Easy!'}]}), 200);
      if (path == '/api/chat/conversations/c1') return http.Response(jsonEncode({'data': conv}), 200);
      return http.Response('{"error":"nf"}', 404);
    });
    final s = Session()..role = Role.indiaStaff..userId = 'me1'..debugRepo = SourceEasyRepository(api: ServerClient(baseUrl: 'http://x', httpClient: mock), store: LocalStore(_NoDb()), perms: const Permissions(Role.indiaStaff));
    await t.binding.setSurfaceSize(const Size(420, 900));
    await t.pumpWidget(ChangeNotifierProvider.value(value: s, child: MaterialApp(
      supportedLocales: AppLocalizations.supportedLocales,
      localizationsDelegates: const [AppLocalizations.delegate, GlobalMaterialLocalizations.delegate, GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
      home: const SupportChatScreen(conversationId: 'c1'),
    )));
    await t.pumpAndSettle();
    expect(find.descendant(of: find.byKey(const Key('site-chip')), matching: find.text('Fortune Engineering')), findsOneWidget);
    expect(find.textContaining('Waiting 12 min'), findsOneWidget);
    expect(find.text('Not claimed yet'), findsOneWidget);
    await t.tap(find.byKey(const Key('claim-btn')));
    await t.pumpAndSettle();
    expect(posts.containsKey('/api/chat/conversations/c1/claim'), isTrue);
    expect(find.text('You are handling this chat'), findsOneWidget);
    expect(find.byKey(const Key('release-btn')), findsOneWidget);
    await t.tap(find.byKey(const Key('mute-btn')));
    await t.pumpAndSettle();
    expect(posts['/api/chat/conversations/c1/mute'], {'muted': true});
    expect(find.byIcon(Icons.notifications_off), findsOneWidget);
    ScaffoldMessenger.of(t.element(find.byKey(const Key('support-chat-screen')))).hideCurrentSnackBar();
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('canned-btn')));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('canned-k1')));
    await t.pumpAndSettle();
    expect(find.text('Thanks for contacting Source Easy!'), findsOneWidget); // inserted into the composer
    await t.tap(find.byKey(const Key('convert-btn')));
    await t.pumpAndSettle();
    await t.tap(find.text('Convert'));
    await t.pumpAndSettle();
    ScaffoldMessenger.of(t.element(find.byKey(const Key('support-chat-screen')))).hideCurrentSnackBar();
    await t.pumpAndSettle();
    expect(posts.containsKey('/api/chat/conversations/c1/convert-lead'), isTrue);
    expect(find.byKey(const Key('lead-chip')), findsOneWidget);
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 1));
  });

  test('offline queue: network failure → failed (auto retry later), server rejection → manual retry only', () async {
    var online = false;
    var reject = false;
    final sent = <String>[];
    final mock = MockClient((req) async {
      if (!online) throw http.ClientException('no network');
      if (reject) return http.Response('{"error":"Not allowed"}', 403);
      sent.add((jsonDecode(req.body) as Map)['content'] as String);
      return http.Response('{"data":{"id":"m"}}', 200);
    });
    final repo = SourceEasyRepository(api: ServerClient(baseUrl: 'http://x', httpClient: mock), store: LocalStore(_NoDb()), perms: const Permissions(Role.indiaStaff));
    final ob = ChatOutbox(() => repo, retryEvery: const Duration(hours: 1));
    final states = <OutboxState>[];
    final it = await ob.send('c1', 'hello offline');
    states.add(it.state);
    expect(it.state, OutboxState.failed);
    expect(it.rejected, isFalse);
    expect(ob.forConversation('c1').length, 1);
    online = true;
    await ob.kick();
    expect(sent, ['hello offline']);
    expect(ob.forConversation('c1'), isEmpty);
    reject = true;
    final it2 = await ob.send('c1', 'nope');
    expect(it2.state, OutboxState.failed);
    expect(it2.rejected, isTrue);
    reject = false;
    await ob.kick(); // rejected items are not retried automatically
    expect(sent, ['hello offline']);
    await ob.retry(it2);
    expect(sent, ['hello offline', 'nope']);
    ob.dispose();
  });

  test('quick reply from the notification sends the reply and marks the chat read', () async {
    const ch = MethodChannel('sourceeasy/notify');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(ch, (c) async => null);
    final posts = <String>[];
    final mock = MockClient((req) async {
      if (req.method == 'POST') { posts.add(req.url.path); return http.Response('{"data":{"ok":true}}', 200); }
      return http.Response(jsonEncode({'data': [{'id': 'n5', 'kind': 'CHAT_MESSAGE', 'conversationId': 'c7', 'leadId': null, 'read': false}], 'unread': 1}), 200);
    });
    final repo = SourceEasyRepository(api: ServerClient(baseUrl: 'http://x', httpClient: mock), store: LocalStore(_NoDb()), perms: const Permissions(Role.indiaStaff));
    final nc = NotificationCenter(repo, live: false);
    final replies = <String>[];
    nc.onQuickReply = (cid, text) async { replies.add('$cid:$text'); return true; };
    nc.start();
    await nc.poll();
    Object? result;
    await TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.handlePlatformMessage('sourceeasy/notify',
        const StandardMethodCodec().encodeMethodCall(const MethodCall('notifAction', {'action': 'reply', 'conversationId': 'c7', 'text': 'On it!'})),
        (d) { result = const StandardMethodCodec().decodeEnvelope(d!); });
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect(replies, ['c7:On it!']);
    expect(result, isTrue);
    expect(posts, containsAll(['/api/chat/conversations/c7/read', '/api/notifications/n5/read']));
    expect(NotificationCenter.tagOf(AppNotification(id: 'n5', kind: 'CHAT_MESSAGE', conversationId: 'c7')), 'se-chat-c7');
    expect(NotificationCenter.tagOf(AppNotification(id: 'n6', kind: 'ASSIGNED', leadId: 'L1')), 'se-n6');
    nc.stop();
  });

  test('waited-for label', () {
    final now = DateTime(2026, 11, 29, 12);
    expect(waitedFor(now.subtract(const Duration(seconds: 20)), now), '<1 min');
    expect(waitedFor(now.subtract(const Duration(minutes: 7)), now), '7 min');
    expect(waitedFor(now.subtract(const Duration(minutes: 125)), now), '2 h 5 min');
    expect(waitedFor(now.subtract(const Duration(days: 3)), now), '3 d');
  });

  test('Firebase push stays off until the super admin configures it (keep-alive fallback)', () async {
    var registered = 0;
    final t = await Push.init((_) async => registered++, config: () async => {'enabled': false});
    expect(t, isNull);
    expect(registered, 0);
  });
}
