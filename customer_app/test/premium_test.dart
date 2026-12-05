import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:source_easy_customer/api.dart';
import 'package:source_easy_customer/main.dart';
import 'package:source_easy_customer/screens/premium.dart';
import 'package:source_easy_customer/session.dart';

import 'fake_server.dart';

void main() {
  test('login asks for the persistent app session; restore renews it silently and stores the new token', () async {
    final s = FakeServer()..mustChange = false;
    final kv = MemoryKeyValue();
    final session = Session(PortalApi(baseUrl: 'https://x.test', client: s.client), kv);
    await session.signIn('9876543210', 'temp-pass-1');
    expect(await kv.read(Session.tokenKey), 'tok1');
    final again = Session(PortalApi(baseUrl: 'https://x.test', client: s.client), kv);
    await again.restore();
    await Future<void>.delayed(Duration.zero);
    await Future<void>.delayed(Duration.zero);
    expect(again.signedIn, isTrue);
    expect(s.renewals, 1);
    expect(await kv.read(Session.tokenKey), 'tok2');
  });

  testWidgets('new customer registers with an email code (mobile collected, not verified) and lands signed in', (t) async {
    t.view.physicalSize = const Size(800, 3000); t.view.devicePixelRatio = 1; addTearDown(t.view.reset);
    final s = FakeServer()..signupEnabled = true;
    final session = Session(PortalApi(baseUrl: 'https://x.test', client: s.client), MemoryKeyValue());
    await session.restore();
    await t.pumpWidget(CustomerApp(session: session, live: false));
    await t.pumpAndSettle();
    await t.tap(find.text('Sign in'));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('login-register')));
    await t.pumpAndSettle();
    for (final e in {'name': 'New Buyer', 'email': 'new@example.test', 'phone': '9000000001', 'password': 'long-pass-1', 'again': 'long-pass-1'}.entries) {
      await t.enterText(find.byKey(Key('reg-${e.key}')), e.value);
    }
    await t.tap(find.byKey(const Key('reg-submit')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('reg-note')), findsOneWidget);
    await t.enterText(find.byKey(const Key('reg-code')), '000000');
    await t.tap(find.byKey(const Key('reg-submit')));
    await t.pumpAndSettle();
    expect(find.text('Invalid OTP'), findsOneWidget);
    await t.enterText(find.byKey(const Key('reg-code')), '123456');
    await t.tap(find.byKey(const Key('reg-submit')));
    await t.pumpAndSettle();
    expect(session.signedIn, isTrue);
    expect(s.signupBodies.single['app'], true);
    expect(s.signupBodies.single['phone'], '9000000001');
    expect(s.signupBodies.single.containsKey('phoneTicket'), isFalse);
  });

  testWidgets('premium request: fee shown before paying, checkout opens outside the app, payment confirmed on return', (t) async {
    t.view.physicalSize = const Size(800, 3000); t.view.devicePixelRatio = 1; addTearDown(t.view.reset);
    final s = FakeServer()..mustChange = false;
    final api = PortalApi(baseUrl: 'https://x.test', client: s.client);
    await Session(api, MemoryKeyValue()).signIn('9876543210', 'temp-pass-1');
    final opened = <Uri>[];
    await t.pumpWidget(MaterialApp(home: PremiumListScreen(api: api, open: (u) async { opened.add(u); return true; })));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('premium-from-FIND_SUPPLIER')), findsNothing);
    expect(find.byKey(const Key('premium-from-SOURCE_PRODUCT')), findsOneWidget);
    await t.tap(find.byKey(const Key('premium-new')));
    await t.pumpAndSettle();
    expect(find.textContaining('₹999'), findsWidgets);
    await t.enterText(find.byKey(const Key('ps-product')), 'Steel bottle');
    await t.ensureVisible(find.byKey(const Key('ps-pay')));
    await t.tap(find.byKey(const Key('ps-pay')));
    await t.pumpAndSettle();
    expect(s.premiumPays, ['PR1']);
    expect(opened.single.path, '/pay/premium/checkout');
    expect(opened.single.queryParameters, {'g': 'razorpay', 'order': 'PS-2026-0001-P1-abc123', 'key': 'rzp_test_xxxxxxxx', 'amount': '99900', 'm': 'test'});
    expect(find.byKey(const Key('pd-check')), findsOneWidget);
    s.premiumPaid = true;
    await t.tap(find.byKey(const Key('pd-check')));
    await t.pumpAndSettle();
    expect(find.text('Paid'), findsOneWidget);
    expect(s.calls.where((c) => !c.contains('/api/portal/') && !c.contains('/api/public/')), isEmpty);
  });

  testWidgets('free fallback: shows payments opening soon and submits without opening payment', (t) async {
    t.view.physicalSize = const Size(800, 3000); t.view.devicePixelRatio = 1; addTearDown(t.view.reset);
    final s = FakeServer()..mustChange = false..premiumFree = true;
    final api = PortalApi(baseUrl: 'https://x.test', client: s.client);
    await Session(api, MemoryKeyValue()).signIn('9876543210', 'temp-pass-1');
    final opened = <Uri>[];
    await t.pumpWidget(MaterialApp(home: PremiumListScreen(api: api, open: (u) async { opened.add(u); return true; })));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('premium-free-FIND_SUPPLIER')), findsNothing);
    expect(find.byKey(const Key('premium-free-SOURCE_PRODUCT')), findsOneWidget);
    expect(find.byKey(const Key('premium-from-SOURCE_PRODUCT')), findsOneWidget);
    await t.tap(find.byKey(const Key('premium-new')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('ps-free')), findsOneWidget);
    expect(find.text('Submit request'), findsOneWidget);
    await t.enterText(find.byKey(const Key('ps-product')), 'Steel bottle');
    await t.ensureVisible(find.byKey(const Key('ps-pay')));
    await t.tap(find.byKey(const Key('ps-pay')));
    await t.pumpAndSettle();
    expect(s.premiumPays, isEmpty);
    expect(opened, isEmpty);
    expect(find.text('In review'), findsOneWidget);
    expect(find.text('Payments opening soon — this request is free for now'), findsWidgets);
  });
}
