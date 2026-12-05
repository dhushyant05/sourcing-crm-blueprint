import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:source_easy_customer/api.dart';
import 'package:source_easy_customer/main.dart';
import 'package:source_easy_customer/screens/premium.dart';
import 'package:source_easy_customer/screens/register.dart';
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

  testWidgets('new customer registers (name, mobile, email required) and sees the pending-verification message; no session yet', (t) async {
    t.view.physicalSize = const Size(800, 3000); t.view.devicePixelRatio = 1; addTearDown(t.view.reset);
    final s = FakeServer();
    final session = Session(PortalApi(baseUrl: 'https://x.test', client: s.client), MemoryKeyValue());
    await session.restore();
    await t.pumpWidget(CustomerApp(session: session, live: false));
    await t.pumpAndSettle();
    await t.tap(find.text('Sign in'));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('login-register')));
    await t.pumpAndSettle();
    // Client-side validation: bad mobile / email never reach the server.
    await t.enterText(find.byKey(const Key('reg-name')), 'New Buyer');
    await t.enterText(find.byKey(const Key('reg-phone')), '12345');
    await t.tap(find.byKey(const Key('reg-submit')));
    await t.pumpAndSettle();
    expect(find.textContaining('10-digit Indian mobile'), findsOneWidget);
    await t.enterText(find.byKey(const Key('reg-phone')), '+91 90000 00001');
    await t.enterText(find.byKey(const Key('reg-email')), 'nope');
    await t.tap(find.byKey(const Key('reg-submit')));
    await t.pumpAndSettle();
    expect(find.textContaining('valid email'), findsOneWidget);
    expect(s.signupBodies, isEmpty);
    await t.enterText(find.byKey(const Key('reg-email')), 'new@example.test');
    await t.enterText(find.byKey(const Key('reg-company')), 'TEST Co');
    await t.tap(find.byKey(const Key('reg-submit')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('reg-done')), findsOneWidget);
    expect(find.textContaining('our team will call you to verify'), findsOneWidget);
    expect(session.signedIn, isFalse);
    expect(s.signupBodies.single['app'], true);
    expect(s.signupBodies.single['phone'], '+91 90000 00001');
    expect(s.signupBodies.single.containsKey('password'), isFalse);
  });

  test('Indian mobile validation', () {
    for (final ok in ['9876543210', '+91 98765 43210', '919876543210', '09876543210']) { expect(validIndianMobile(ok), isTrue, reason: ok); }
    for (final bad in ['12345', '5876543210', '+1 9876543210', '98765432101']) { expect(validIndianMobile(bad), isFalse, reason: bad); }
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
