import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:source_easy/data/api/server_client.dart';
import 'package:source_easy/data/mail/mail_api.dart';
import 'package:source_easy/data/models/models.dart';
import 'package:source_easy/l10n/gen/app_localizations.dart';
import 'package:source_easy/ui/screens/mail_screen.dart';

/// TEST data only — shapes of the server's /api/mail responses.
Map<String, dynamic> _box(String id, String addr, {bool connected = true, int unread = 0}) =>
    {'id': id, 'address': addr, 'displayName': addr.split('@').first, 'kind': 'SHARED', 'audience': 'INDIA', 'unread': unread, 'connected': connected, 'lastSyncAt': null, 'syncError': null};
final _row = {'threadId': 't1', 'subject': 'TEST Brass valves quote', 'snippet': 'Please send the price', 'from': 'TEST Buyer', 'fromEmail': 'buyer@example.test',
  'to': [{'email': 'support@sourceeasy.test', 'name': null}], 'date': '2026-12-05T10:00:00Z', 'count': 2, 'unread': true, 'starred': false, 'hasAttachments': true,
  'status': null, 'spam': false, 'leadId': 'L1', 'customerId': 'C1'};
Map<String, dynamic> _msg(String id, {bool seen = true, String folder = 'INBOX'}) => {'id': id, 'threadId': 't1', 'folder': folder, 'messageId': '<$id@example.test>',
  'from': {'email': 'buyer@example.test', 'name': 'TEST Buyer'}, 'to': [{'email': 'support@sourceeasy.test', 'name': null}, {'email': 'ops@example.test', 'name': null}], 'cc': [],
  'subject': 'TEST Brass valves quote', 'text': 'Please send the price for 500 valves.', 'html': '<p>Please</p>', 'remoteImages': false, 'date': '2026-12-05T10:00:00Z',
  'seen': seen, 'starred': false, 'spam': false, 'status': null, 'error': null, 'attachments': [{'id': 'a1', 'name': 'spec.pdf', 'mime': 'application/pdf', 'size': 2048, 'url': '/api/mail/messages/$id/attachments/a1'}],
  'leadId': 'L1', 'customerId': 'C1'};

class _Server {
  _Server({this.enabled = true, this.connected = true});
  final bool enabled, connected;
  final calls = <http.Request>[];
  late final client = MockClient((req) async {
    calls.add(req);
    final p = req.url.path;
    Object body;
    if (p == '/api/mail/status') { body = {'data': {'enabled': enabled, 'configured': enabled && connected, 'unread': 3, 'isSuperAdmin': false}}; }
    else if (p == '/api/mail/mailboxes') { body = enabled ? {'enabled': true, 'data': [_box('b1', 'support@sourceeasy.test', connected: connected, unread: 3), _box('b2', 'sales@sourceeasy.test', connected: connected)]} : {'enabled': false, 'data': []}; }
    else if (p == '/api/mail/threads') { body = {'more': false, 'data': req.url.queryParameters['folder'] == 'INBOX' ? [_row] : []}; }
    else if (p == '/api/mail/threads/t1') { body = {'data': {'threadId': 't1', 'subject': 'TEST Brass valves quote', 'mailbox': {'id': 'b1', 'address': 'support@sourceeasy.test'}, 'messages': [_msg('m1'), _msg('m2', seen: false)], 'link': {'leadId': 'L1', 'leadRef': 'SE-0001', 'customerId': 'C1', 'customerName': 'TEST Customer'}}}; }
    else if (p.endsWith('/action') || p == '/api/mail/sync') { body = {'data': {'ok': true}}; }
    else if (p == '/api/mail/signature') { body = {'data': {'html': '<b>TEST Agent</b><br>Source Easy'}}; }
    else if (p == '/api/mail/send') { body = {'data': {'id': 'm9', 'status': 'SENT'}}; }
    else { return http.Response('{"error":"not found"}', 404); }
    return http.Response(jsonEncode(body), 200, headers: {'content-type': 'application/json'});
  });
  MailApi get api => MailApi(ServerClient(baseUrl: 'http://x', token: 't', httpClient: client));
}

Widget _app(Widget home) => MaterialApp(localizationsDelegates: const [AppLocalizations.delegate, GlobalMaterialLocalizations.delegate, GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
    supportedLocales: AppLocalizations.supportedLocales, home: home);

void main() {
  test('models parse the server shapes', () {
    final t = MailThreadRow.fromJson(_row);
    expect(t.unread, isTrue);
    expect(t.customer, isTrue);
    expect(t.to.single.email, 'support@sourceeasy.test');
    final m = MailMessage.fromJson(_msg('m1'));
    expect(m.attachments.single.url, '/api/mail/messages/m1/attachments/a1');
    expect(m.from.toString(), 'TEST Buyer <buyer@example.test>');
  });

  test('typed text becomes escaped HTML; signature HTML becomes text', () {
    expect(mailTextToHtml('Hi <b>\n\nThanks & bye'), '<div>Hi &lt;b&gt;</div><br><div>Thanks &amp; bye</div>');
    expect(mailHtmlToText('<b>TEST Agent</b><br>Source &amp; Co'), 'TEST Agent\nSource & Co');
  });

  test('send: JSON without files, reply id and forward data passed through', () async {
    final s = _Server();
    await s.api.send(mailbox: 'b1', to: 'buyer@example.test', subject: 'Re: x', text: 'Hello', replyToId: 'm1');
    final j = jsonDecode(s.calls.last.body) as Map;
    expect(j['mailbox'], 'b1');
    expect(j['replyToId'], 'm1');
    expect(j['html'], '<div>Hello</div>');
    await s.api.send(mailbox: 'b1', to: 'x@example.test', subject: 'Fwd: x', text: '', forwardMessageId: 'm1', forwardAttIds: ['a1']);
    expect(jsonDecode((jsonDecode(s.calls.last.body) as Map)['forwardFrom'] as String), {'messageId': 'm1', 'attIds': ['a1']});
    expect((jsonDecode(s.calls.last.body) as Map).containsKey('replyToId'), isFalse);
  });

  test('email notification deep link parses mailbox and thread', () {
    final n = AppNotification.fromJson({'id': 'n1', 'kind': 'MAIL', 'product': 'TEST Buyer: Quote', 'detail': 'mail:b1:<t1@example.test>'});
    final w = mailTarget(n.detail) as MailScreen;
    expect(w.mailboxId, 'b1');
    expect(w.openThreadId, '<t1@example.test>');
    expect((mailTarget(null) as MailScreen).mailboxId, isNull);
  });

  testWidgets('disabled-safe: setup prompt when email is not configured', (tester) async {
    final s = _Server(enabled: false);
    await tester.pumpWidget(_app(MailScreen(api: s.api)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mail-setup')), findsOneWidget);
    // The More-tab row stays hidden for non-admins.
    await tester.pumpWidget(_app(Scaffold(body: MailTile(api: s.api))));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('more-mail')), findsNothing);
  });

  testWidgets('inbox → thread (marks read) → reply sends from the mailbox', (tester) async {
    final s = _Server();
    await tester.pumpWidget(_app(MailScreen(api: s.api)));
    await tester.pumpAndSettle();
    expect(find.text('TEST Brass valves quote'), findsOneWidget);
    expect(find.text('support@sourceeasy.test'), findsOneWidget);
    await tester.tap(find.byKey(const Key('thread-t1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mail-subject')), findsOneWidget);
    expect(find.textContaining('TEST Customer'), findsOneWidget);
    expect(s.calls.any((r) => r.url.path == '/api/mail/threads/t1/action' && (jsonDecode(r.body) as Map)['action'] == 'read'), isTrue);
    await tester.tap(find.byKey(const Key('reply-m2')));
    await tester.pumpAndSettle();
    expect((tester.widget(find.byKey(const Key('mail-to'))) as TextField).controller!.text, 'buyer@example.test');
    expect((tester.widget(find.byKey(const Key('mail-body-input'))) as TextField).controller!.text, contains('TEST Agent'));
    await tester.tap(find.byKey(const Key('mail-send')));
    await tester.pumpAndSettle();
    final send = s.calls.lastWhere((r) => r.url.path == '/api/mail/send');
    final j = jsonDecode(send.body) as Map;
    expect(j['mailbox'], 'b1');
    expect(j['replyToId'], 'm2');
    expect(j['subject'], 'Re: TEST Brass valves quote');
    expect(find.byKey(const Key('mail-subject')), findsOneWidget); // back on the thread
  });

  testWidgets('More-tab Mail row shows the unread badge when configured', (tester) async {
    final s = _Server();
    await tester.pumpWidget(_app(Scaffold(body: MailTile(api: s.api))));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('more-mail')), findsOneWidget);
    expect(find.text('3'), findsOneWidget);
  });
}
