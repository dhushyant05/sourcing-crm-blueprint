import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:source_easy_customer/api.dart';
import 'package:source_easy_customer/background_alerts.dart';
import 'package:source_easy_customer/notifications.dart';
import 'package:source_easy_customer/push.dart';
import 'package:source_easy_customer/session.dart';

import 'fake_server.dart';

class FakeLocal implements LocalNotifier {
  final shown = <(String, String, String?)>[];
  @override
  Future<bool> show(String title, String body, NotifTarget? target, {int number = 0}) async { shown.add((title, body, target?.encode())); return true; }
  @override
  Future<NotifTarget?> takeTapped() async => null;
}

class FakeScheduler implements BackgroundScheduler {
  int registered = 0, cancelled = 0;
  @override
  Future<void> register() async => registered++;
  @override
  Future<void> cancel() async => cancelled++;
}

Map<String, dynamic> n(String id, String at, {String title = 'Quote ready', bool read = false, Map<String, dynamic>? target}) => {
      'id': id, 'template': 'QUOTE_READY', 'title': title, 'body': 'Body $id', 'reference': 'SE-2612-0001',
      'target': target ?? {'kind': 'request', 'id': 'L1'}, 'createdAt': at, 'read': read};

/// Fake server + a store holding the customer's session token, exactly what the worker finds on the phone.
Future<(FakeServer, MemoryKeyValue, BackgroundAlertCheck, FakeLocal)> rig({DateTime? now}) async {
  final s = FakeServer()..mustChange = false;
  final api = PortalApi(baseUrl: 'https://x.test', client: s.client);
  await api.login('9876543210', 'temp-pass-1');
  final store = MemoryKeyValue()..data[Session.tokenKey] = api.token!;
  final local = FakeLocal();
  final worker = PortalApi(baseUrl: 'https://x.test', client: s.client);
  final check = BackgroundAlertCheck(store: store, api: worker, notifier: local, now: now == null ? null : () => now);
  return (s, store, check, local);
}

void main() {
  test('first run only sets the cursor: the backlog never rings', () async {
    final (s, store, check, local) = await rig();
    s.notifs.addAll([n('A', '2026-12-05T10:00:00Z'), n('B', '2026-12-05T11:00:00Z')]);
    expect(await check.run(), BgOutcome.baseline);
    expect(local.shown, isEmpty);
    expect(store.data[bgCursorKey], '2026-12-05T11:00:00.000Z');
    expect(s.pollCalls.single, isNull); // no cursor sent the first time
  });

  test('a new alert rings once with its deep link; running again does not repeat it; the cursor persists', () async {
    final (s, store, check, local) = await rig();
    s.notifs.add(n('A', '2026-12-05T10:00:00Z'));
    await check.run();
    s.notifs.add(n('B', '2026-12-05T12:00:00Z', title: 'Order confirmed', target: {'kind': 'shipping', 'id': 'S9'}));
    expect(await check.run(), BgOutcome.rang);
    expect(local.shown, [('Order confirmed', 'Body B', 'shipping:S9')]);
    expect(s.pollCalls.last, '2026-12-05T10:00:00.000Z');
    expect(store.data[bgCursorKey], '2026-12-05T12:00:00.000Z');
    expect(await check.run(), BgOutcome.nothingNew);
    expect(local.shown, hasLength(1));
    // Same alert returned again by the server (e.g. a cursor that did not advance) still does not ring twice.
    store.data[bgCursorKey] = '2026-12-05T10:00:00.000Z';
    expect(await check.run(), BgOutcome.silenced);
    expect(local.shown, hasLength(1));
  });

  test('alerts the app already showed (or that were read) do not ring; read alerts are never fetched', () async {
    final (s, store, check, local) = await rig();
    s.notifs.add(n('A', '2026-12-05T10:00:00Z'));
    await check.run();
    s.notifs.addAll([n('B', '2026-12-05T11:00:00Z'), n('C', '2026-12-05T11:30:00Z', read: true)]);
    store.data[alertedKey] = jsonEncode(['B']); // the open app already rang B
    expect(await check.run(), BgOutcome.silenced);
    expect(local.shown, isEmpty);
    expect(jsonDecode(store.data[alertedKey]!), contains('B'));
  });

  test('a burst is capped: newest alerts ring, the rest become one summary', () async {
    final (s, _, check, local) = await rig();
    s.notifs.add(n('A', '2026-12-05T10:00:00Z'));
    await check.run();
    for (var i = 1; i <= 5; i++) { s.notifs.add(n('N$i', '2026-12-05T1$i:00:00Z', title: 'Alert $i')); }
    await check.run();
    expect(local.shown.map((e) => e.$1), ['Alert 4', 'Alert 5', 'Source Easy']);
    expect(local.shown.last.$2, contains('3 more'));
  });

  test('respects the customer\'s App notifications choice; cursor still moves so turning it on never rings old alerts', () async {
    final (s, store, check, local) = await rig();
    s.notifs.add(n('A', '2026-12-05T10:00:00Z'));
    await check.run();
    s.prefs['push'] = false;
    s.notifs.add(n('B', '2026-12-05T11:00:00Z'));
    expect(await check.run(), BgOutcome.nothingNew);
    expect(local.shown, isEmpty);
    expect(store.data[bgCursorKey], '2026-12-05T11:00:00.000Z');
    s.prefs['push'] = true;
    expect(await check.run(), BgOutcome.nothingNew);
    expect(local.shown, isEmpty);
  });

  test('does not ring when Firebase push is registered (it already shows the alert)', () async {
    final (s, store, check, local) = await rig();
    s.notifs.add(n('A', '2026-12-05T10:00:00Z'));
    await check.run();
    store.data[bgFcmKey] = '1';
    s.notifs.add(n('B', '2026-12-05T11:00:00Z'));
    expect(await check.run(), BgOutcome.silenced);
    expect(local.shown, isEmpty);
  });

  test('logged out: nothing is fetched and the job asks to be cancelled', () async {
    final (s, store, check, local) = await rig();
    store.data.remove(Session.tokenKey);
    var halted = 0;
    check.onHalt = () async => halted++;
    expect(await check.run(), BgOutcome.signedOut);
    expect(s.pollCalls, isEmpty);
    expect(halted, 1);
    expect(local.shown, isEmpty);
  });

  test('expired session: quiet stop (no crash, no notification, no more calls) until the next sign-in', () async {
    final (s, store, check, local) = await rig();
    s.notifs.add(n('A', '2026-12-05T10:00:00Z'));
    await check.run();
    s.validToken = 'someone-else'; // the stored token is no longer valid
    var halted = 0;
    check.onHalt = () async => halted++;
    expect(await check.run(), BgOutcome.authExpired);
    expect(halted, 1);
    expect(store.data.containsKey(bgHaltKey), isTrue);
    expect(store.data.containsKey(Session.tokenKey), isTrue); // the app, not the job, signs the customer out
    final calls = s.calls.length;
    expect(await check.run(), BgOutcome.halted);
    expect(s.calls.length, calls); // no requests while halted
    expect(local.shown, isEmpty);
  });

  test('server errors and offline are swallowed and retried next period; a pending password change is skipped', () async {
    final (s, store, check, local) = await rig();
    s.pollStatus = 500;
    expect(await check.run(), BgOutcome.failed);
    s.pollStatus = 403;
    expect(await check.run(), BgOutcome.skipped);
    expect(store.data.containsKey(bgHaltKey), isFalse);
    final offline = BackgroundAlertCheck(store: store, api: PortalApi(baseUrl: 'https://x.test', client: FakeServer().client..close()), notifier: local);
    expect(await offline.run(), isIn([BgOutcome.failed, BgOutcome.authExpired]));
    expect(local.shown, isEmpty);
  });

  test('renews the long-lived session about weekly and stores the new token only if the app did not change it meanwhile', () async {
    var t = DateTime.utc(2026, 12, 6);
    final (s, store, check, _) = await rig(now: t);
    final first = store.data[Session.tokenKey];
    await check.run();
    expect(s.renewals, 1);
    expect(store.data[Session.tokenKey], isNot(first));
    await check.run();
    expect(s.renewals, 1); // not due yet
    t = t.add(const Duration(days: 8));
    final b = BackgroundAlertCheck(store: store, api: PortalApi(baseUrl: 'https://x.test', client: s.client), notifier: FakeLocal(), now: () => t);
    await b.run();
    expect(s.renewals, 2);
  });

  test('start() arms the job and clears a previous halt; stop() cancels it and wipes the job state', () async {
    final sched = FakeScheduler(), store = MemoryKeyValue()..data[bgHaltKey] = 'x'..data[bgCursorKey] = 'y'..data[bgPermAskedKey] = '1';
    final bg = BackgroundAlerts(sched, store);
    await bg.start();
    expect(sched.registered, 1);
    expect(store.data.containsKey(bgHaltKey), isFalse);
    await bg.stop();
    expect(sched.cancelled, 1);
    expect(store.data.containsKey(bgCursorKey), isFalse);
    expect(store.data[bgPermAskedKey], '1'); // the phone's permission is per app, not per customer
  });

  test('session: sign-in starts the job, sign-out cancels it and clears the alert memory; a forced password change waits', () async {
    final s = FakeServer();
    final sched = FakeScheduler(), store = MemoryKeyValue();
    final session = Session(PortalApi(baseUrl: 'https://x.test', client: s.client), store, background: BackgroundAlerts(sched, store));
    await session.signIn('9876543210', 'temp-pass-1'); // must change password first
    await Future<void>.delayed(Duration.zero);
    expect(sched.registered, 0);
    await session.changePassword('temp-pass-1', 'new-pass-12345');
    await Future<void>.delayed(Duration.zero);
    expect(sched.registered, 1);
    store.data[bgCursorKey] = 'c'; store.data[alertedKey] = '["A"]';
    await session.signOut();
    expect(sched.cancelled, 1);
    expect(store.data.containsKey(bgCursorKey), isFalse);
    expect(store.data.containsKey(alertedKey), isFalse);
    expect(store.data.containsKey(Session.tokenKey), isFalse);
  });

  test('app restart with a saved token re-arms the job; a rejected token does not', () async {
    final s = FakeServer()..mustChange = false;
    final api = PortalApi(baseUrl: 'https://x.test', client: s.client);
    await api.login('9876543210', 'temp-pass-1');
    final sched = FakeScheduler(), store = MemoryKeyValue()..data[Session.tokenKey] = api.token!;
    final ok = Session(PortalApi(baseUrl: 'https://x.test', client: s.client), store, background: BackgroundAlerts(sched, store));
    await ok.restore();
    await Future<void>.delayed(Duration.zero);
    expect(sched.registered, 1);
    s.validToken = 'rotated';
    final sched2 = FakeScheduler();
    final bad = Session(PortalApi(baseUrl: 'https://x.test', client: s.client), store, background: BackgroundAlerts(sched2, store));
    await bad.restore();
    expect(sched2.registered, 0);
    expect(sched2.cancelled, greaterThanOrEqualTo(1)); // cleared (more than once is harmless)
  });
}
