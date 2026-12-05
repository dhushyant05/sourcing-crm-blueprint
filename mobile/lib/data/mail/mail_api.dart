import 'dart:convert';

import '../api/server_client.dart';

/// Own email (Zoho Mail India / Google mailboxes) — same endpoints as the staff web Mail page. The server enforces
/// who sees which mailbox (personal mailboxes are private; China never sees customer mail).
class MailBox {
  MailBox({required this.id, required this.address, required this.displayName, required this.kind, this.unread = 0, this.connected = false, this.syncError});
  final String id, address, displayName, kind;
  final int unread;
  final bool connected;
  final String? syncError;
  factory MailBox.fromJson(Map<String, dynamic> j) => MailBox(id: '${j['id']}', address: '${j['address'] ?? ''}', displayName: '${j['displayName'] ?? j['address'] ?? ''}',
      kind: '${j['kind'] ?? 'SHARED'}', unread: (j['unread'] as num?)?.toInt() ?? 0, connected: j['connected'] == true, syncError: j['syncError'] as String?);
}

class MailAddr {
  const MailAddr(this.email, [this.name]);
  final String email;
  final String? name;
  String get label => (name ?? '').isNotEmpty ? name! : email;
  @override
  String toString() => (name ?? '').isNotEmpty ? '$name <$email>' : email;
  static MailAddr fromJson(dynamic j) => j is Map ? MailAddr('${j['email'] ?? ''}', j['name'] as String?) : MailAddr('$j');
  static List<MailAddr> list(dynamic j) => j is List ? j.map(fromJson).toList() : const [];
}

class MailThreadRow {
  MailThreadRow({required this.threadId, required this.subject, required this.snippet, required this.from, required this.to, required this.date, this.count = 1,
      this.unread = false, this.starred = false, this.hasAttachments = false, this.status, this.spam = false, this.customer = false});
  final String threadId, subject, snippet, from;
  final List<MailAddr> to;
  final DateTime? date;
  final int count;
  final bool unread, starred, hasAttachments, spam, customer;
  final String? status;
  factory MailThreadRow.fromJson(Map<String, dynamic> j) => MailThreadRow(threadId: '${j['threadId']}', subject: '${j['subject'] ?? ''}', snippet: '${j['snippet'] ?? ''}',
      from: '${j['from'] ?? ''}', to: MailAddr.list(j['to']), date: DateTime.tryParse('${j['date']}'), count: (j['count'] as num?)?.toInt() ?? 1, unread: j['unread'] == true,
      starred: j['starred'] == true, hasAttachments: j['hasAttachments'] == true, status: j['status'] as String?, spam: j['spam'] == true, customer: j['customerId'] != null);
}

class MailAttachment {
  MailAttachment({required this.id, required this.name, required this.mime, required this.size, required this.url});
  final String id, name, mime, url;
  final int size;
  factory MailAttachment.fromJson(Map<String, dynamic> j) =>
      MailAttachment(id: '${j['id']}', name: '${j['name'] ?? 'file'}', mime: '${j['mime'] ?? 'application/octet-stream'}', size: (j['size'] as num?)?.toInt() ?? 0, url: '${j['url']}');
}

class MailMessage {
  MailMessage({required this.id, required this.folder, required this.from, required this.to, required this.cc, required this.subject, required this.text,
      this.date, this.seen = true, this.starred = false, this.spam = false, this.status, this.error, this.attachments = const []});
  final String id, folder, subject, text;
  final MailAddr from;
  final List<MailAddr> to, cc;
  final DateTime? date;
  final bool seen, starred, spam;
  final String? status, error;
  final List<MailAttachment> attachments;
  factory MailMessage.fromJson(Map<String, dynamic> j) => MailMessage(id: '${j['id']}', folder: '${j['folder'] ?? 'INBOX'}', from: MailAddr.fromJson(j['from']),
      to: MailAddr.list(j['to']), cc: MailAddr.list(j['cc']), subject: '${j['subject'] ?? ''}', text: '${j['text'] ?? ''}', date: DateTime.tryParse('${j['date']}'),
      seen: j['seen'] != false, starred: j['starred'] == true, spam: j['spam'] == true, status: j['status'] as String?, error: j['error'] as String?,
      attachments: ((j['attachments'] as List?) ?? const []).whereType<Map>().map((e) => MailAttachment.fromJson(Map<String, dynamic>.from(e))).toList());
}

class MailThread {
  MailThread({required this.threadId, required this.subject, required this.messages, this.leadId, this.leadRef, this.customerName});
  final String threadId, subject;
  final List<MailMessage> messages;
  final String? leadId, leadRef, customerName;
  factory MailThread.fromJson(Map<String, dynamic> j) {
    final link = j['link'] is Map ? Map<String, dynamic>.from(j['link'] as Map) : const <String, dynamic>{};
    return MailThread(threadId: '${j['threadId']}', subject: '${j['subject'] ?? ''}', leadId: link['leadId'] as String?, leadRef: link['leadRef'] as String?,
        customerName: link['customerName'] as String?,
        messages: ((j['messages'] as List?) ?? const []).whereType<Map>().map((e) => MailMessage.fromJson(Map<String, dynamic>.from(e))).toList());
  }
}

const mailFolders = ['INBOX', 'STARRED', 'SENT', 'DRAFTS', 'ARCHIVE', 'SPAM', 'TRASH'];
const mailMaxFileBytes = 10 * 1024 * 1024, mailMaxTotalBytes = 20 * 1024 * 1024;

String _esc(String s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
/// Plain text typed on the phone becomes simple HTML (the server sanitizes it again).
String mailTextToHtml(String s) => s.split('\n').map((l) => l.isEmpty ? '<br>' : '<div>${_esc(l)}</div>').join();
/// Signature HTML shown as text in the phone composer.
String mailHtmlToText(String h) => h
    .replaceAll(RegExp(r'<br\s*/?>|</(p|div|li|tr)>', caseSensitive: false), '\n')
    .replaceAll(RegExp(r'<[^>]+>'), '')
    .replaceAll('&nbsp;', ' ').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&')
    .replaceAll(RegExp(r'\n{3,}'), '\n\n').trim();

class MailApi {
  MailApi(this.c);
  final ServerClient c;
  static String _e(String s) => Uri.encodeComponent(s);

  Future<({bool enabled, bool configured, int unread, bool superAdmin})> status() async {
    final d = ((await c.send('GET', '/api/mail/status') as Map)['data'] as Map?) ?? const {};
    return (enabled: d['enabled'] == true, configured: d['configured'] == true, unread: (d['unread'] as num?)?.toInt() ?? 0, superAdmin: d['isSuperAdmin'] == true);
  }

  Future<({bool enabled, List<MailBox> boxes})> mailboxes() async {
    final j = await c.send('GET', '/api/mail/mailboxes') as Map;
    return (enabled: j['enabled'] == true, boxes: ((j['data'] as List?) ?? const []).whereType<Map>().map((e) => MailBox.fromJson(Map<String, dynamic>.from(e))).toList());
  }

  Future<({List<MailThreadRow> rows, bool more})> threads(String mailbox, String folder, {String q = '', int offset = 0}) async {
    final j = await c.send('GET', '/api/mail/threads', query: {'mailbox': mailbox, 'folder': folder, if (q.isNotEmpty) 'q': q, if (offset > 0) 'offset': '$offset'}) as Map;
    return (rows: ((j['data'] as List?) ?? const []).whereType<Map>().map((e) => MailThreadRow.fromJson(Map<String, dynamic>.from(e))).toList(), more: j['more'] == true);
  }

  Future<MailThread> thread(String mailbox, String id) async =>
      MailThread.fromJson(Map<String, dynamic>.from((await c.send('GET', '/api/mail/threads/${_e(id)}', query: {'mailbox': mailbox}) as Map)['data'] as Map));

  /// read / unread / star / unstar / move (folder) / delete (scope = TRASH or SPAM).
  Future<void> act(String mailbox, String threadId, String action, {String? folder, String? scope}) =>
      c.send('POST', '/api/mail/threads/${_e(threadId)}/action', query: {'mailbox': mailbox}, body: {'action': action, 'folder': ?folder, 'scope': ?scope});

  Future<void> sync(String mailbox) => c.send('POST', '/api/mail/sync', body: {'mailbox': mailbox});

  Future<String> signature() async => '${(((await c.send('GET', '/api/mail/signature') as Map)['data'] as Map?) ?? const {})['html'] ?? ''}';

  Future<List<int>> attachment(MailAttachment a) => c.getBytes(a.url);

  /// Sends through the mailbox (SMTP at Zoho/Google); a copy lands in its Sent folder.
  Future<void> send({required String mailbox, required String to, String cc = '', String bcc = '', required String subject, required String text,
      String? replyToId, String? forwardMessageId, List<String> forwardAttIds = const [], List<String> files = const []}) async {
    final fields = <String, String>{'mailbox': mailbox, 'to': to, 'cc': cc, 'bcc': bcc, 'subject': subject, 'html': mailTextToHtml(text),
      'replyToId': ?replyToId,
      if (forwardMessageId != null) 'forwardFrom': jsonEncode({'messageId': forwardMessageId, 'attIds': forwardAttIds})};
    if (files.isEmpty) {
      await c.send('POST', '/api/mail/send', body: fields);
    } else {
      await c.upload('/api/mail/send', files, fields: fields);
    }
  }
}
