import 'package:flutter/material.dart';

import '../api.dart';
import '../session.dart';

/// New-customer registration (manual verification). Name, mobile and email are required; company, city and GSTIN optional.
/// Nothing is activated here: the Source Easy team calls the number to verify and emails the login details.
class RegisterScreen extends StatefulWidget {
  const RegisterScreen({super.key, required this.session, this.status});
  final Session session;
  final Json? status;
  @override
  State<RegisterScreen> createState() => _RegisterScreenState();
}

/// Indian 10-digit mobile (6-9 start); +91 / 91 / 0 prefixes and spaces allowed.
bool validIndianMobile(String raw) {
  var d = raw.replaceAll(RegExp(r'[\s\-().]'), '');
  if (d.startsWith('+91')) {
    d = d.substring(3);
  } else if (RegExp(r'^91\d{10}$').hasMatch(d)) {
    d = d.substring(2);
  } else if (RegExp(r'^0\d{10}$').hasMatch(d)) {
    d = d.substring(1);
  }
  return RegExp(r'^[6-9]\d{9}$').hasMatch(d);
}

class _RegisterScreenState extends State<RegisterScreen> {
  final _c = {for (final k in ['name', 'phone', 'email', 'company', 'city', 'gst']) k: TextEditingController()};
  bool _busy = false;
  String? _err, _done;

  Future<void> _submit() async {
    final email = _c['email']!.text.trim(), gst = _c['gst']!.text.trim().toUpperCase().replaceAll(' ', '');
    if (_c['name']!.text.trim().isEmpty) return setState(() => _err = 'Enter your name');
    if (!validIndianMobile(_c['phone']!.text)) return setState(() => _err = 'Enter a valid 10-digit Indian mobile number (+91 optional)');
    if (!RegExp(r'^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$').hasMatch(email)) return setState(() => _err = 'Enter a valid email address');
    if (gst.isNotEmpty && !RegExp(r'^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$').hasMatch(gst)) return setState(() => _err = 'Enter a valid 15-character GSTIN, or leave it empty');
    setState(() { _busy = true; _err = null; });
    try {
      final r = await widget.session.api.register({'name': _c['name']!.text.trim(), 'phone': _c['phone']!.text.trim(), 'email': email,
        'company': _c['company']!.text.trim(), 'city': _c['city']!.text.trim(), 'gst': gst});
      if (mounted) setState(() => _done = (r['message'] as String?) ?? 'Thanks, our team will call you to verify and email your login details.');
    } on PortalError catch (e) { if (mounted) setState(() => _err = e.message); }
    catch (_) { if (mounted) setState(() => _err = 'Could not reach Source Easy. Check your connection.'); }
    finally { if (mounted) setState(() => _busy = false); }
  }

  Widget _f(String k, String l, {TextInputType? type, List<String>? hints, TextCapitalization cap = TextCapitalization.none}) => Padding(padding: const EdgeInsets.only(bottom: 12),
      child: TextField(key: Key('reg-$k'), controller: _c[k], keyboardType: type, autofillHints: hints, textCapitalization: cap, decoration: InputDecoration(labelText: l, border: const OutlineInputBorder())));

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Create your account')),
        body: ListView(padding: const EdgeInsets.all(20), children: _done != null ? [
          const Icon(Icons.check_circle_outline, color: Colors.green, size: 48),
          const SizedBox(height: 12),
          const Text('Registration received', key: Key('reg-done'), textAlign: TextAlign.center, style: TextStyle(fontSize: 20, fontWeight: FontWeight.w600)),
          const SizedBox(height: 8),
          Text(_done!, textAlign: TextAlign.center),
          const SizedBox(height: 8),
          Text('Your account is pending verification. Sign in once you receive the email with your login details.', textAlign: TextAlign.center, style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 20),
          FilledButton(key: const Key('reg-back'), onPressed: () => Navigator.of(context).pop(), style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)), child: const Text('Back to sign in')),
        ] : [
          Text('Register once. Our team will call your mobile number to verify you and email your login details.', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 16),
          _f('name', 'Your name *', hints: const [AutofillHints.name], cap: TextCapitalization.words),
          _f('phone', 'Mobile number *', type: TextInputType.phone, hints: const [AutofillHints.telephoneNumber]),
          _f('email', 'Email *', type: TextInputType.emailAddress, hints: const [AutofillHints.email]),
          _f('company', 'Company', cap: TextCapitalization.words), _f('city', 'City', cap: TextCapitalization.words),
          _f('gst', 'GSTIN (optional)', cap: TextCapitalization.characters),
          if (_err != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(_err!, key: const Key('reg-error'), style: const TextStyle(color: Colors.red))),
          FilledButton(key: const Key('reg-submit'), onPressed: _busy ? null : _submit, style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
              child: Text(_busy ? 'Please wait…' : 'Register')),
          const SizedBox(height: 12),
          Text('Mobile number and email are required. Sourcing and shipping requests open once your account is verified.', textAlign: TextAlign.center, style: TextStyle(fontSize: 13, color: Theme.of(context).colorScheme.onSurfaceVariant)),
        ]),
      );
}
