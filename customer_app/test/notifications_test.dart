import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:source_easy_customer/api.dart';
import 'package:source_easy_customer/draggable_bubble.dart';
import 'package:source_easy_customer/notifications.dart';
import 'package:source_easy_customer/push.dart';
import 'package:source_easy_customer/screens/home.dart';
import 'package:source_easy_customer/session.dart';

import 'fake_server.dart';

class FakeLocal implements LocalNotifier {
  final shown = <(String, String, String?)>[];
  NotifTarget? tapped;
  @override
  Future<void> show(String title, String body, NotifTarget? target) async => shown.add((title, body, target?.encode()));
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
}
