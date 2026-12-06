import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:source_easy_customer/api.dart';
import 'package:source_easy_customer/dash_links.dart';
import 'package:source_easy_customer/screens/home.dart';
import 'package:source_easy_customer/notifications.dart';
import 'package:source_easy_customer/push.dart';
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

Map<String, dynamic> dash({int quotes = 1, Map<String, dynamic>? quoteTarget, int open = 2}) => {
      'summary': {'openRequests': open, 'awaitingAction': quotes, 'quotesToReview': quotes, 'ordersInProgress': 0, 'shipments': 0},
      'cardLinks': {
        'openRequests': {'filter': 'open', 'target': open == 1 ? {'kind': 'request', 'id': 'L1'} : null},
        'awaitingAction': {'filter': 'action', 'target': quotes == 1 ? {'kind': 'request', 'id': 'L1'} : null},
        'quotesToReview': {'filter': 'quotes', 'target': quotes == 1 ? (quoteTarget ?? {'kind': 'request', 'id': 'L1'}) : null},
        'ordersInProgress': {'filter': 'orders', 'target': null},
        'shipments': {'filter': 'ships', 'target': null},
      },
      'actionNeeded': [
        for (var i = 0; i < quotes; i++)
          {'kind': 'QUOTE', 'title': 'Review quote SE-Q${i + 1}', 'detail': 'Item', 'reference': 'SE-Q${i + 1}', 'target': {'kind': 'request', 'id': i == 0 ? 'L1' : 'L2'}, 'at': null},
      ],
      'activity': [
        {'at': '2026-12-01T05:30:00Z', 'text': 'Quote ready', 'reference': 'SE-2611-0001', 'target': {'kind': 'request', 'id': 'L1'}}
      ],
      'premium': [],
      'unread': 0,
    };

Future<(FakeServer, Session)> signedIn() async {
  final s = FakeServer()..mustChange = false..requests.add(quoteRequest());
  final session = Session(PortalApi(baseUrl: 'https://x.test', client: s.client), MemoryKeyValue());
  await session.api.login('9876543210', 'temp-pass-1');
  await session.restore();
  return (s, session);
}

void main() {
  test('cardNav opens the item when the API says there is exactly one, otherwise a list filter', () {
    final one = cardNav(dash(quotes: 1), 'quotesToReview');
    expect(one.opensItem, isTrue);
    expect(one.target?.encode(), 'request:L1');
    expect(one.filter, 'quotes');
    final many = cardNav(dash(quotes: 2), 'quotesToReview');
    expect(many.opensItem, isFalse);
    expect(many.target, isNull);
    expect(many.filter, 'quotes');
    expect(cardNav(dash(quotes: 1), 'ordersInProgress').opensItem, isFalse);
    expect(cardNav(dash(open: 1), 'openRequests').target?.encode(), 'request:L1');
  });

  test('request and shipping rows honour the URL / chip filter', () {
    expect(requestMatchesFilter({'closed': false, 'quotesWaiting': 1, 'stage': 'QUOTE_READY'}, 'quotes'), isTrue);
    expect(requestMatchesFilter({'closed': false, 'quotesWaiting': 0, 'stage': 'SOURCING'}, 'quotes'), isFalse);
    expect(requestMatchesFilter({'closed': false, 'quotesWaiting': 0, 'stage': 'ORDER'}, 'orders'), isTrue);
    expect(shippingMatchesFilter({'quoteWaiting': true, 'status': 'QUOTED'}, 'action'), isTrue);
    expect(shippingMatchesFilter({'quoteWaiting': false, 'canReply': false, 'status': 'QUOTED'}, 'action'), isFalse);
  });

  testWidgets('tapping Quotes to review with exactly 1 opens that request', (t) async {
    final (s, session) = await signedIn();
    s.dashboard = dash(quotes: 1);
    await t.pumpWidget(MaterialApp(home: HomeScreen(session: session, live: false, local: FakeLocal())));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('dash-quotes')));
    await t.pumpAndSettle();
    expect(find.text('Brass lamps'), findsWidgets);
    expect(find.byKey(const Key('dash-filter-chip')), findsNothing);
  });

  testWidgets('tapping Quotes to review with several opens the filtered list; the chip is removable', (t) async {
    final (s, session) = await signedIn();
    s.requests.add({
      'id': 'L2', 'type': 'SOURCING', 'reference': 'SE-2611-0002', 'product': 'Steel trays', 'quantity': 100, 'unit': 'pcs',
      'createdAt': '2026-11-02T05:30:00Z', 'stage': 'SOURCING', 'stageIndex': 1, 'closed': false, 'quotesWaiting': 0,
      'files': [], 'timeline': [], 'quotes': [], 'orders': [],
    });
    s.dashboard = dash(quotes: 2);
    await t.pumpWidget(MaterialApp(home: HomeScreen(session: session, live: false, local: FakeLocal())));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('dash-quotes')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('dash-filter-chip')), findsOneWidget);
    expect(find.text('Quotes to review'), findsWidgets);
    expect(find.textContaining('SE-2611-0001'), findsOneWidget);
    expect(find.textContaining('SE-2611-0002'), findsNothing);
    await t.tap(find.byKey(const Key('dash-filter-clear')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('dash-filter-chip')), findsNothing);
    expect(find.textContaining('SE-2611-0001'), findsOneWidget);
    expect(find.textContaining('SE-2611-0002'), findsOneWidget);
  });

  testWidgets('Action needed and recent activity open the request', (t) async {
    final (s, session) = await signedIn();
    s.dashboard = dash(quotes: 1);
    await t.pumpWidget(MaterialApp(home: HomeScreen(session: session, live: false, local: FakeLocal())));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('dash-act-QUOTE-SE-Q1')));
    await t.pumpAndSettle();
    expect(find.text('Brass lamps'), findsWidgets);
    await t.pageBack();
    await t.pumpAndSettle();
    await t.tap(find.text('Quote ready'));
    await t.pumpAndSettle();
    expect(find.text('Brass lamps'), findsWidgets);
  });
}
