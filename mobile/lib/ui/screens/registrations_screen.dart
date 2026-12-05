import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../services/session.dart';

/// Customer registrations (manual verification). Super admin / Marketplace Team approve, reject, note and reset; India roles
/// with customer-view rights see it read-only (the server decides via `canDecide`). China never gets here (server 403).
/// The temporary password is shown once in a dialog and never stored on the phone.
class RegistrationsScreen extends StatefulWidget {
  const RegistrationsScreen({super.key});
  @override
  State<RegistrationsScreen> createState() => _RegistrationsScreenState();
}

class _RegistrationsScreenState extends State<RegistrationsScreen> {
  static const _tabs = ['PENDING', 'APPROVED', 'REJECTED'];
  String _tab = 'PENDING';
  late Future<List<Map<String, dynamic>>> _f = _load();
  Future<List<Map<String, dynamic>>> _load() async {
    final j = await context.read<Session>().repo.api.send('GET', '/api/portal-admin/login-requests', query: {'status': _tab}) as Map<String, dynamic>;
    return ((j['data'] as List?) ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
  }
  void _reload() => setState(() => _f = _load());
  Future<Map<String, dynamic>> _post(String id, String action, [Map<String, dynamic>? body]) async {
    final j = await context.read<Session>().repo.api.send('POST', '/api/portal-admin/login-requests/${Uri.encodeComponent(id)}/$action', body: body ?? <String, dynamic>{}) as Map<String, dynamic>;
    return (j['data'] as Map).cast<String, dynamic>();
  }
  void _snack(String m) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(m)));
  Future<String?> _ask(String title, String hint, {bool required = false}) async {
    final c = TextEditingController();
    return showDialog<String>(context: context, builder: (d) => AlertDialog(title: Text(title), content: TextField(key: const Key('reg-input'), controller: c, autofocus: true, decoration: InputDecoration(hintText: hint)),
        actions: [TextButton(onPressed: () => Navigator.pop(d), child: const Text('Cancel')), FilledButton(onPressed: () { if (required && c.text.trim().isEmpty) return; Navigator.pop(d, c.text.trim()); }, child: const Text('OK'))]));
  }
  Future<void> _issued(Map<String, dynamic> x) async {
    final pw = '${x['tempPassword']}', mail = x['email'] as Map?;
    final text = mail == null ? '' : '${mail['subject']}\n\n${mail['text']}';
    await showDialog<void>(context: context, barrierDismissible: false, builder: (d) => AlertDialog(
      title: const Text('Temporary password'),
      content: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        const Text('Shown only once. Send it to the customer\'s registered email; they set their own password at first sign-in.', style: TextStyle(fontSize: 12)),
        const SizedBox(height: 12),
        SelectableText(pw, key: const Key('reg-temp-password'), style: const TextStyle(fontFamily: 'monospace', fontSize: 20, letterSpacing: 2)),
        TextButton.icon(onPressed: () { Clipboard.setData(ClipboardData(text: pw)); _snack('Password copied'); }, icon: const Icon(Icons.copy), label: const Text('Copy password')),
        if (mail != null) ...[
          Text('Email to ${mail['to']}', style: const TextStyle(fontWeight: FontWeight.w600)),
          TextButton.icon(key: const Key('reg-copy-email'), onPressed: () { Clipboard.setData(ClipboardData(text: text)); _snack('Email text copied'); }, icon: const Icon(Icons.mail_outline), label: const Text('Copy email text')),
          if (x['canEmail'] == true) TextButton.icon(onPressed: () async {
            try { await _post('${x['request']?['id'] ?? ''}', 'send-login-email', {'password': pw}); _snack('Email sent'); } catch (e) { _snack('$e'); }
          }, icon: const Icon(Icons.send), label: const Text('Send by email')),
        ],
      ])),
      actions: [FilledButton(onPressed: () => Navigator.pop(d), child: const Text('Done'))],
    ));
  }
  Future<void> _act(Future<void> Function() f) async { try { await f(); } catch (e) { if (mounted) _snack('$e'); } if (mounted) _reload(); }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Customer registrations')),
        body: Column(children: [
          Padding(padding: const EdgeInsets.all(8), child: SegmentedButton<String>(
            segments: [for (final t in _tabs) ButtonSegment(value: t, label: Text(t == 'PENDING' ? 'Pending' : t == 'APPROVED' ? 'Approved' : 'Rejected'))],
            selected: {_tab}, onSelectionChanged: (s) { _tab = s.first; _reload(); })),
          Expanded(child: FutureBuilder<List<Map<String, dynamic>>>(future: _f, builder: (c, s) {
            if (s.hasError) return Center(child: Padding(padding: const EdgeInsets.all(24), child: Text('${s.error}')));
            if (!s.hasData) return const Center(child: CircularProgressIndicator());
            if (s.data!.isEmpty) return const Center(child: Text('Nothing here.'));
            return RefreshIndicator(onRefresh: () async => _reload(), child: ListView(children: [for (final r in s.data!) _row(r)]));
          })),
        ]),
      );

  Widget _row(Map<String, dynamic> r) {
    final id = '${r['id']}', decide = r['canDecide'] == true, st = '${r['status']}';
    final lines = <String>[
      [r['email'], r['city'], if (r['gst'] != null) 'GST ${r['gst']}'].whereType<Object>().join(' · '),
      '${'${r['createdAt'] ?? ''}'.split('T').first}${r['source'] == 'REGISTER' ? ' · registered' : ' · enquiry ${r['leadRef'] ?? ''}'}',
      if (st == 'REJECTED' && r['reason'] != null) 'Reason: ${r['reason']}',
      if (r['note'] != null) 'Note: ${r['note']}',
    ].where((x) => x.trim().isNotEmpty).toList();
    return Card(margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 6), child: Padding(padding: const EdgeInsets.all(12), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text('${r['name']}${r['company'] != null ? ' · ${r['company']}' : ''}', style: const TextStyle(fontWeight: FontWeight.w600)),
      InkWell(key: Key('reg-phone-$id'), onTap: () { Clipboard.setData(ClipboardData(text: '${r['phone']}')); _snack('Number copied — paste it in your dialer'); },
          child: Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Row(children: [const Icon(Icons.phone, size: 16), const SizedBox(width: 4), Text('${r['phone']}', style: TextStyle(color: Theme.of(context).colorScheme.primary))]))),
      for (final l in lines) Text(l, style: const TextStyle(fontSize: 12)),
      if (decide) Wrap(spacing: 8, children: [
        if (st == 'PENDING') FilledButton(key: Key('reg-approve-$id'), onPressed: () => _act(() async {
          final note = await _ask('Approve ${r['name']}?', 'Note, e.g. called, verified');
          if (note == null) return;
          await _issued(await _post(id, 'approve', {'createNew': true, if (note.isNotEmpty) 'note': note}));
        }), child: const Text('Approve')),
        if (st == 'PENDING') OutlinedButton(onPressed: () => _act(() async {
          final reason = await _ask('Reject ${r['name']}', 'Reason (required)', required: true);
          if (reason != null) await _post(id, 'reject', {'reason': reason});
        }), child: const Text('Reject')),
        if (st == 'APPROVED' && r['login'] != null) OutlinedButton(onPressed: () => _act(() async { await _issued(await _post(id, 'reset-password')); }), child: const Text('Reset password')),
        TextButton(onPressed: () => _act(() async { final n = await _ask('Note', 'e.g. called, verified'); if (n != null) await _post(id, 'note', {'note': n}); }), child: const Text('Note')),
      ]),
    ])));
  }
}
