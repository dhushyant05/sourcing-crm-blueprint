import 'dart:async';

import 'package:flutter/material.dart';

import '../api.dart';
import '../session.dart';

/// New-customer registration: the email is verified with a one-time code; the mobile number is collected (verified later).
/// After this the customer signs in with their password, and the app keeps them signed in.
class RegisterScreen extends StatefulWidget {
  const RegisterScreen({super.key, required this.session, required this.status});
  final Session session;
  final Json status;
  @override
  State<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends State<RegisterScreen> {
  final _c = {for (final k in ['name', 'company', 'city', 'email', 'phone', 'password', 'again', 'code']) k: TextEditingController()};
  bool _codeSent = false, _busy = false;
  int _wait = 0;
  Timer? _t;
  String? _err, _note;
  int get _len => (widget.status['codeLength'] as num?)?.toInt() ?? 6;
  @override
  void dispose() { _t?.cancel(); super.dispose(); }

  Future<void> _send() async {
    final email = _c['email']!.text.trim();
    if (_c['name']!.text.trim().isEmpty) return setState(() => _err = 'Enter your name');
    if (!RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]{2,}$').hasMatch(email)) return setState(() => _err = 'Enter a valid email');
    if (_c['phone']!.text.replaceAll(RegExp(r'\D'), '').length < 10) return setState(() => _err = 'Enter your mobile number');
    if (_c['password']!.text.length < 8) return setState(() => _err = 'Use a password of at least 8 characters');
    if (_c['password']!.text != _c['again']!.text) return setState(() => _err = 'The passwords do not match');
    setState(() { _busy = true; _err = null; });
    try {
      final r = await widget.session.api.signupSendCode(email);
      _wait = (r['resendInSec'] as num?)?.toInt() ?? 30;
      _t?.cancel(); _t = Timer.periodic(const Duration(seconds: 1), (t) { if (!mounted || _wait <= 0) { t.cancel(); return; } setState(() => _wait--); });
      setState(() { _codeSent = true; _note = 'We sent a $_len-digit code to $email. It is valid for ${widget.status['validityMinutes'] ?? 5} minutes.'; });
    } on PortalError catch (e) { setState(() => _err = e.message); }
    catch (_) { setState(() => _err = 'Could not reach Source Easy. Check your connection.'); }
    finally { if (mounted) setState(() => _busy = false); }
  }

  Future<void> _finish() async {
    setState(() { _busy = true; _err = null; });
    try {
      final email = _c['email']!.text.trim();
      final ticket = await widget.session.api.signupVerify(email, _c['code']!.text.trim());
      await widget.session.register({'name': _c['name']!.text.trim(), 'company': _c['company']!.text.trim(), 'city': _c['city']!.text.trim(), 'email': email, 'phone': _c['phone']!.text.trim(), 'password': _c['password']!.text, 'emailTicket': ticket});
      if (mounted) Navigator.of(context).popUntil((r) => r.isFirst);
    } on PortalError catch (e) { if (mounted) setState(() => _err = e.message); }
    catch (_) { if (mounted) setState(() => _err = 'Could not reach Source Easy. Check your connection.'); }
    finally { if (mounted) setState(() => _busy = false); }
  }

  InputDecoration _d(String l) => InputDecoration(labelText: l, border: const OutlineInputBorder());
  Widget _f(String k, String l, {TextInputType? type, bool hide = false, List<String>? hints}) => Padding(padding: const EdgeInsets.only(bottom: 12),
      child: TextField(key: Key('reg-$k'), controller: _c[k], keyboardType: type, obscureText: hide, autofillHints: hints, enabled: !_codeSent, decoration: _d(l)));
  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Create your account')),
        body: ListView(padding: const EdgeInsets.all(20), children: [
          Text('New to Source Easy? Register once with your email and mobile. After that you sign in with your password.', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 16),
          _f('name', 'Your name *', hints: const [AutofillHints.name]), _f('company', 'Company'), _f('city', 'City'),
          _f('email', 'Email *', type: TextInputType.emailAddress, hints: const [AutofillHints.email]),
          _f('phone', 'Mobile number *', type: TextInputType.phone, hints: const [AutofillHints.telephoneNumber]),
          _f('password', 'Password (at least 8 characters) *', hide: true), _f('again', 'Password again *', hide: true),
          if (_codeSent) ...[
            if (_note != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(_note!, key: const Key('reg-note'))),
            TextField(key: const Key('reg-code'), controller: _c['code'], keyboardType: TextInputType.number, maxLength: _len, autofillHints: const [AutofillHints.oneTimeCode], textAlign: TextAlign.center,
                style: const TextStyle(fontSize: 24, letterSpacing: 8), decoration: _d('Email code')),
          ],
          if (_err != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(_err!, key: const Key('reg-error'), style: const TextStyle(color: Colors.red))),
          FilledButton(key: const Key('reg-submit'), onPressed: _busy ? null : (_codeSent ? _finish : _send), style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
              child: Text(_busy ? 'Please wait…' : _codeSent ? 'Verify and create account' : 'Send email code')),
          if (_codeSent) Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
            TextButton(onPressed: _busy ? null : () => setState(() { _codeSent = false; _c['code']!.clear(); }), child: const Text('Change details')),
            TextButton(key: const Key('reg-resend'), onPressed: _busy || _wait > 0 ? null : _send, child: Text(_wait > 0 ? 'Resend in ${_wait}s' : 'Resend code')),
          ]),
        ]),
      );
}
