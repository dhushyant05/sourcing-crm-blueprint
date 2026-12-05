import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:source_easy_customer/api.dart';
import 'package:source_easy_customer/draggable_bubble.dart';
import 'package:source_easy_customer/notifications.dart';
import 'package:source_easy_customer/push.dart';
import 'package:source_easy_customer/screens/home.dart';
import 'package:source_easy_customer/screens/support_chat.dart';
import 'package:source_easy_customer/session.dart';

import 'fake_server.dart';

class FakeLocal implements LocalNotifier {
  final shown = <(String, String, String?)>[];
  NotifTarget? tapped;
  @override
  Future<bool> show(String title, String body, NotifTarget? target, {int number = 0}) async { shown.add((title, body, target?.encode())); return true; }
  @override
  Future<NotifTarget?> takeTapped() async { final t = tapped; tapped = null; return t; }
}

Map<String, dynamic> notif(String id, String title, {bool read = false, String template = 'QUOTE_SENT', Map<String, dynamic>? target}) => {
      'id': id, 'template': template, 'title': title, 'body': 'Body of $title', 'reference': 'SE-2611-0001',
      'target': target ?? {'kind': 'request', 'id': 'L1'}, 'createdAt': '2026-12-01T05:30:00Z', 'read': read};

Future<(FakeServer, Session)> signedIn() async {
  final s = FakeServer()..mustChange = false..requests.add(quoteRequest());
  final session = Session(PortalApi(baseUrl: 'https://x.test', client: s.client), MemoryKeyValue());
  await session.api.login('9876543210', 'temp-pass-1');
  await session.restore();
  return (s, session);
}

void main() {
  test('targets are validated before deep-linking', () {
    expect(NotifTarget.parse('request', 'L1')?.encode(), 'request:L1');
    expect(NotifTarget.parse('support', null)?.encode(), 'support');
    expect(NotifTarget.parse('request', null), isNull);
    expect(NotifTarget.parse('staff', 'X'), isNull);
    expect(NotifTarget.parse('request', '../../x'), isNull);
    expect(NotifTarget.decode('premium:PR1')?.kind, 'premium');
    expect(const PushMessage(data: {'target': 'shipping', 'targetId': 'S1'}).target?.encode(), 'shipping:S1');
  });

  test('backlog at sign-in never rings; each new alert rings once; push-registered phones are not double-notified', () async {
    final (s, session) = await signedIn();
    final local = FakeLocal();
    var push = false;
    s.notifs.add(notif('N1', 'Old quote'));
    final c = NotificationCenter(session.api, store: session.store, local: local, pushActive: () => push);
    await c.refresh();
    expect(c.unread, 1);
    expect(local.shown, isEmpty);
    s.notifs.insert(0, notif('N2', 'Payment received', template: 'PREMIUM_RECEIPT', target: {'kind': 'premium', 'id': 'PR1'}));
    await c.refresh();
    await c.refresh();
    expect(local.shown, [('Payment received', 'Body of Payment received', 'premium:PR1')]);
    push = true;
    s.notifs.insert(0, notif('N3', 'Quote ready'));
    await c.refresh();
    expect(local.shown.length, 1);
    // A fresh centre (app restart) remembers what already rang.
    final c2 = NotificationCenter(session.api, store: session.store, local: local, pushActive: () => false);
    await c2.refresh();
    s.notifs.insert(0, notif('N4', 'Order update', template: 'ORDER_UPDATE'));
    await c2.refresh();
    expect(local.shown.map((e) => e.$1), ['Payment received', 'Order update']);
    await c2.markAll();
    expect(c2.unread, 0);
    expect(s.calls, contains('POST /api/portal/notifications/read-all'));
    c.dispose(); c2.dispose();
  });

  test('every staff chat message rings (not one per chat), shows on the chat badge, and is silent while that chat is open', () async {
    final (s, session) = await signedIn();
    final local = FakeLocal();
    var chatOpen = false;
    final c = NotificationCenter(session.api, store: session.store, local: local, pushActive: () => false,
        suppress: (n) => chatOpen && n['template'] == 'SUPPORT_REPLY');
    await c.refresh(); // sign-in backlog: nothing rings
    final sup = {'kind': 'support', 'id': 'C1'};
    s.notifs.insert(0, notif('S1', 'Source Easy replied to your chat', template: 'SUPPORT_REPLY', target: sup));
    await c.refresh();
    s.notifs.insert(0, notif('S2', 'Source Easy replied to your chat', template: 'SUPPORT_REPLY', target: sup));
    await c.refresh();
    expect(local.shown.length, 2);
    expect(local.shown.every((e) => e.$3 == 'support:C1'), isTrue);
    expect(c.supportUnread, 2);
    chatOpen = true; // reading the conversation right now: remembered, never rings
    s.notifs.insert(0, notif('S3', 'Source Easy replied to your chat', template: 'SUPPORT_REPLY', target: sup));
    await c.refresh();
    chatOpen = false;
    await c.refresh();
    expect(local.shown.length, 2);
    expect(c.supportUnread, 3);
    expect(c.toasts.length, 2); // in-app banners for the two that rang
    c.dispose();
  });

  test('badge label is 1, 2 … 9, then 9+', () {
    expect(badgeLabel(1), '1');
    expect(badgeLabel(9), '9');
    expect(badgeLabel(10), '9+');
    expect(badgeLabel(99), '9+');
  });

  testWidgets('Inbox badge + alerts list; tapping an alert marks it read and opens the request; dashboard shows action needed', (t) async {
    final (s, session) = await signedIn();
    s.notifs.addAll([notif('N1', 'Quote ready for SE-2611-0001'), notif('N0', 'Request received', read: true)]);
    s.dashboard = {
      'summary': {'openRequests': 2, 'awaitingAction': 1, 'quotesToReview': 1, 'ordersInProgress': 0, 'shipments': 0},
      'actionNeeded': [{'kind': 'QUOTE', 'title': 'Review quote SE-2611-0001-Q1', 'detail': 'Brass lamps', 'reference': 'SE-2611-0001', 'target': {'kind': 'request', 'id': 'L1'}, 'at': null}],
      'activity': [{'at': '2026-12-01T05:30:00Z', 'text': 'Quote ready', 'reference': 'SE-2611-0001', 'target': {'kind': 'request', 'id': 'L1'}}],
      'premium': [{'id': 'PR1', 'reference': 'PS-2026-0001', 'product': 'Steel bottle', 'status': 'IN_REVIEW', 'statusLabel': 'In review', 'paymentStatus': 'PAID'}],
      'unread': 1,
    };
    await t.pumpWidget(MaterialApp(home: HomeScreen(session: session, live: false, local: FakeLocal())));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('dashboard')), findsOneWidget);
    expect(find.text('Review quote SE-2611-0001-Q1'), findsOneWidget);
    expect(find.text('Paid'), findsOneWidget);
    expect(find.byKey(const Key('chat-bubble')), findsOneWidget);

    await t.tap(find.byKey(const Key('nav-inbox')));
    await t.pumpAndSettle();
    expect(find.text('Quote ready for SE-2611-0001'), findsOneWidget);
    expect(find.text('1 new'), findsOneWidget);
    await t.tap(find.text('Quote ready for SE-2611-0001'));
    await t.pumpAndSettle();
    expect(s.calls, contains('POST /api/portal/notifications/N1/read'));
    expect(find.text('Brass lamps'), findsWidgets); // request detail opened
    await t.pageBack();
    await t.pumpAndSettle();
    expect(find.text('1 new'), findsNothing);
  });

  testWidgets('chat bubble drags, snaps to the nearest edge, remembers the spot and opens chat on tap', (t) async {
    final kv = MemoryKeyValue();
    ({bool right, double y})? saved;
    var taps = 0;
    await t.pumpWidget(MaterialApp(home: Scaffold(body: Stack(children: [
      const SizedBox.expand(),
      Positioned.fill(child: DraggableChatBubble(onTap: () => taps++, badge: 3, onMoved: (r, y) { saved = (right: r, y: y); kv.write('pos', '$r,$y'); })),
    ]))));
    await t.pumpAndSettle();
    final b = find.byKey(const Key('chat-bubble'));
    final start = t.getCenter(b);
    expect(start.dx, greaterThan(400)); // starts bottom-right
    expect(find.text('3'), findsOneWidget);
    await t.drag(b, const Offset(-600, -300));
    await t.pumpAndSettle();
    final end = t.getCenter(b);
    expect(end.dx, lessThan(100)); // snapped to the left edge
    expect(end.dy, lessThan(start.dy));
    expect(saved?.right, isFalse);
    expect(await kv.read('pos'), isNotNull);
    await t.tap(b);
    expect(taps, 1);
  });

  testWidgets('chat bubble shows 9+ once ten staff messages are unread', (t) async {
    await t.pumpWidget(MaterialApp(home: Scaffold(body: Stack(children: [
      const SizedBox.expand(),
      Positioned.fill(child: DraggableChatBubble(onTap: () {}, badge: 10)),
    ]))));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('chat-bubble-badge')), findsOneWidget);
    expect(find.text('9+'), findsOneWidget);
    expect(find.text('10'), findsNothing);
  });

  testWidgets('a new staff message shows an in-app banner with Open, and the bubble badge', (t) async {
    final (s, session) = await signedIn();
    final local = FakeLocal();
    await t.pumpWidget(MaterialApp(home: HomeScreen(session: session, live: false, local: local)));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('alert-toast')), findsNothing);
    s.notifs.insert(0, notif('S1', 'Source Easy replied to your chat', template: 'SUPPORT_REPLY', target: {'kind': 'support', 'id': 'C1'}));
    await t.pump(const Duration(seconds: 13));
    await t.pump();
    expect(find.byKey(const Key('alert-toast')), findsOneWidget);
    expect(find.text('Source Easy support'), findsOneWidget);
    expect(find.byKey(const Key('chat-bubble-badge')), findsOneWidget);
    expect(find.text('1'), findsWidgets);
    expect(local.shown, isNotEmpty);
    await t.tap(find.byKey(const Key('alert-toast-open')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('alert-toast')), findsNothing);
    expect(find.text('Chat with Source Easy'), findsWidgets); // opened the chat
  });

  testWidgets('support chat shows the desk Online/Offline within seconds (stream signal or the 10 s refresh)', (t) async {
    final s = FakeServer()..mustChange = false;
    final api = PortalApi(baseUrl: 'https://x.test', client: s.client);
    await api.login('9876543210', 'temp-pass-1');
    await t.pumpWidget(MaterialApp(home: SupportChatScreen(api: api, signedIn: true)));
    await t.pump(const Duration(milliseconds: 50));
    expect(find.textContaining('Online'), findsNothing);
    s.deskOnline = true;
    deskSignal.value++;                                   // the live stream said "presence"
    await t.pump(const Duration(milliseconds: 50));
    await t.pump(const Duration(milliseconds: 50));
    expect(find.textContaining('Online'), findsOneWidget);
    s.deskOnline = false;                                 // no signal: the 10 s refresh still catches it
    await t.pump(const Duration(seconds: 10));
    await t.pump(const Duration(milliseconds: 50));
    expect(find.textContaining('Online'), findsNothing);
    await t.pumpWidget(const SizedBox());                 // leaving the screen stops the timer
    await t.pump(const Duration(seconds: 30));
    await api.presenceHeartbeat();
    expect(s.presenceBeats, 1);
  });
}
