import 'dart:async';

import 'package:flutter/material.dart';

import 'inbox.dart' show ManufacturerCard;
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../format.dart';
import '../widgets.dart';

/// Opens a URL outside the app (Razorpay Checkout in the phone's browser). Replaced in tests.
typedef UrlOpener = Future<bool> Function(Uri url);
Future<bool> openExternal(Uri url) => launchUrl(url, mode: LaunchMode.externalApplication);

const premiumStatusColor = {'AWAITING_PAYMENT': accent, 'SUPPLIER_SHARED': Color(0xFF16A34A), 'CLOSED': Colors.grey, 'REFUNDED': Colors.grey, 'CANCELLED': Colors.grey};

/// Starts a payment: the server creates the Razorpay (or Cashfree) order (amount fixed server-side); we open the hosted checkout and
/// confirm with the server when the customer returns to the app (the webhook confirms it too).
class PremiumPayer with WidgetsBindingObserver {
  PremiumPayer(this.api, this.open, this.onConfirmed);
  final PortalApi api;
  final UrlOpener open;
  final void Function(Json request) onConfirmed;
  String? pendingOrder;
  Future<void> start(String requestId, String purpose) async {
    final p = await api.premiumPay(requestId, purpose);
    pendingOrder = '${p['orderId']}';
    WidgetsBinding.instance.addObserver(this);
    final ok = await open(api.premiumCheckoutUrl(p));
    if (!ok) throw PortalError('Could not open the payment page', 0);
  }
  Future<String?> check() async {
    final o = pendingOrder; if (o == null) return null;
    final r = await api.premiumVerify(o);
    if (r['paymentStatus'] == 'PAID') { pendingOrder = null; WidgetsBinding.instance.removeObserver(this); }
    onConfirmed(r['request'] as Json);
    return '${r['paymentStatus']}';
  }
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) { if (state == AppLifecycleState.resumed) unawaited(check().then<void>((_) {}, onError: (Object _) {})); }
  void dispose() => WidgetsBinding.instance.removeObserver(this);
}

Map<String, dynamic>? premiumService(Json? info, String key) {
  final services = info?['services'];
  if (services is Map && services[key] is Map) return Map<String, dynamic>.from(services[key] as Map);
  if (key == 'FIND_SUPPLIER') return info;
  return null;
}
bool premiumIsFree(Json? s) => s?['billingMode'] != 'paid';
String premiumTitle(String key) => key == 'SOURCE_PRODUCT' ? 'Source a product' : 'Find a supplier';

class PremiumListScreen extends StatefulWidget {
  const PremiumListScreen({super.key, required this.api, this.open = openExternal});
  final PortalApi api;
  final UrlOpener open;
  @override
  State<PremiumListScreen> createState() => _PremiumListScreenState();
}

class _PremiumListScreenState extends State<PremiumListScreen> {
  Json? _d;
  String? _err;
  @override
  void initState() { super.initState(); _load(); }
  Future<void> _load() async {
    try { final d = await widget.api.premiumHome(); if (mounted) setState(() { _d = d; _err = null; }); }
    on PortalError catch (e) { if (mounted) setState(() => _err = e.message); }
    catch (_) { if (mounted) setState(() => _err = 'Could not reach Source Easy. Pull down to try again.'); }
  }
  Future<void> _go(Widget w) async { await Navigator.of(context).push(MaterialPageRoute<Object?>(builder: (_) => w)); _load(); }

  Widget _introCard(Json info, String key, String fallbackPitch) {
    final s = premiumService(info, key);
    final free = premiumIsFree(s);
    return Card(color: brand.withValues(alpha: .06), elevation: 0, child: Padding(padding: const EdgeInsets.all(16), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(free ? '${premiumTitle(key)} · Free' : premiumTitle(key), style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
      const SizedBox(height: 6),
      Text('${s?['pitch'] ?? fallbackPitch}'),
      const SizedBox(height: 8),
      if (s?['fee'] is Map) Text('${inr((s!['fee'] as Map)['total'] ?? (s['fee'] as Map)['from'])} per request${((s['fee'] as Map)['gstPct'] ?? 0) > 0 ? ' incl. GST' : ''}', key: Key('premium-from-$key'), style: const TextStyle(fontWeight: FontWeight.w600, color: brand)),
      if (free && _d != null) Text(s?['promo'] as String? ?? 'Payments opening soon — this request is free for now.', key: Key('premium-free-$key'), style: const TextStyle(fontWeight: FontWeight.w600, color: Color(0xFF047857))),
    ])));
  }

  @override
  Widget build(BuildContext context) {
    final info = (_d?['info'] as Json?) ?? const {};
    final list = ((_d?['requests'] as List?) ?? const []).cast<Json>();
    final enabled = info['enabled'] == true;
    return Scaffold(
      appBar: AppBar(title: const Text('My premium requests')),
      floatingActionButton: enabled ? FloatingActionButton.extended(heroTag: 'premium-new-source', key: const Key('premium-new'), icon: const Icon(Icons.inventory_2_outlined), label: const Text('Source a product'),
          onPressed: () => _go(PremiumNewScreen(api: widget.api, open: widget.open, serviceType: 'SOURCE_PRODUCT'))) : null,
      body: RefreshIndicator(onRefresh: _load, child: ListView(padding: const EdgeInsets.fromLTRB(12, 12, 12, 96), children: [
        _introCard(info, 'SOURCE_PRODUCT', 'Source a product — ₹999 per request. Tell us the product, specifications, quantity, target price and a reference. We source and procure it, then send a Source Easy quote. Supplier identity stays with our team.'),
        const SizedBox(height: 8),
        if (_err != null && _d == null) ErrorRetry(_err!, _load)
        else if (_d == null) const Padding(padding: EdgeInsets.all(32), child: Center(child: CircularProgressIndicator()))
        else if (list.isEmpty) const Padding(padding: EdgeInsets.all(32), child: Text('No premium requests yet.', textAlign: TextAlign.center))
        else ...list.map((r) => Card(child: ListTile(
          key: Key('premium-${r['id']}'),
          title: Text('${r['product']}', maxLines: 2, overflow: TextOverflow.ellipsis),
          subtitle: Text('${r['reference']} · ${r['billingMode'] == 'free' || ((r['price'] as Map?)?['total'] ?? 0) == 0 ? 'Free' : '${inr((r['price'] as Map?)?['total'])} incl. GST'}\n${when(r['createdAt'])}'),
          isThreeLine: true,
          trailing: Pill('${r['statusLabel']}', color: premiumStatusColor[r['status']] ?? brand),
          onTap: () => _go(PremiumDetailScreen(api: widget.api, id: '${r['id']}', open: widget.open)),
        ))),
      ])),
    );
  }
}

class PremiumNewScreen extends StatefulWidget {
  const PremiumNewScreen({super.key, required this.api, this.open = openExternal, this.serviceType = 'SOURCE_PRODUCT'});
  final PortalApi api;
  final UrlOpener open;
  final String serviceType;
  @override
  State<PremiumNewScreen> createState() => _PremiumNewScreenState();
}

class _PremiumNewScreenState extends State<PremiumNewScreen> {
  final _c = {for (final k in ['product', 'description', 'category', 'specs', 'targetPrice', 'quantity', 'destination', 'timeline', 'referenceUrl', 'email']) k: TextEditingController()};
  String _cur = 'INR', _urg = 'STANDARD', _phone = '';
  List<UploadFile> _files = [];
  Json? _price, _info;
  bool _busy = false;
  String? _err;
  Timer? _deb;
  @override
  void initState() {
    super.initState();
    widget.api.premiumHome().then((d) { if (!mounted) return; final c = d['contact'] as Json? ?? {}; _c['email']!.text = '${c['email'] ?? ''}'; setState(() { _info = d['info'] as Json?; _phone = '${c['phone'] ?? ''}'; }); _quote(); }).catchError((Object _) {});
    _c['category']!.addListener(() { _deb?.cancel(); _deb = Timer(const Duration(milliseconds: 300), _quote); });
  }
  @override
  void dispose() { _deb?.cancel(); super.dispose(); }
  Future<void> _quote() async { try { final p = await widget.api.premiumQuote(_c['category']!.text.trim(), _urg, widget.serviceType); if (mounted) setState(() => _price = p); } catch (_) { if (mounted) setState(() => _price = null); } }

  Future<void> _submit() async {
    if (_c['product']!.text.trim().isEmpty) return setState(() => _err = 'Tell us the product you need');
    if (!RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]{2,}$').hasMatch(_c['email']!.text.trim())) return setState(() => _err = 'Add an email so we can reach you');
    final free = premiumIsFree(premiumService(_info, widget.serviceType));
    final p = _price; if (!free && p == null) return;
    setState(() { _busy = true; _err = null; });
    try {
      final r = await widget.api.premiumCreate({for (final e in _c.entries) if (e.value.text.trim().isNotEmpty) e.key: e.value.text.trim(), 'targetCurrency': _cur, 'urgency': _urg, 'serviceType': widget.serviceType, 'expectedTotal': '${free ? 0 : p!['total']}'}, _files);
      if (!mounted) return;
      // Paid mode opens Razorpay Checkout; Free mode goes straight to the request (canPay is false).
      await Navigator.of(context).pushReplacement(MaterialPageRoute<Object?>(builder: (_) => PremiumDetailScreen(api: widget.api, id: '${r['id']}', open: widget.open, payNow: r['canPay'] == true)));
    } on PortalError catch (e) {
      setState(() => _err = e.code == 'fee_changed' ? 'The fee was just updated. Check the new amount and try again.' : e.message);
      if (e.code == 'fee_changed') _quote();
    } catch (_) { setState(() => _err = 'Could not send. Check your connection and try again.'); }
    finally { if (mounted) setState(() => _busy = false); }
  }

  InputDecoration _d(String l, [String? h]) => InputDecoration(labelText: l, hintText: h, border: const OutlineInputBorder());
  Widget _gap() => const SizedBox(height: 12);
  @override
  Widget build(BuildContext context) {
    final p = _price;
    final svc = premiumService(_info, widget.serviceType);
    final fee = (svc?['fee'] as Json?) ?? _info?['fee'] as Json?;
    final freeUi = premiumIsFree(svc);
    final title = widget.serviceType == 'SOURCE_PRODUCT' ? 'Source a product — ₹999 per request' : premiumTitle(widget.serviceType);
    if (svc != null && svc['enabled'] != true) return Scaffold(appBar: AppBar(title: Text(title)), body: const Padding(padding: EdgeInsets.all(24), child: Text('This service opens soon.')));
    return Scaffold(
      appBar: AppBar(title: Text(title)),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        TextField(key: const Key('ps-product'), controller: _c['product'], maxLength: 300, decoration: _d('Product name *', 'e.g. 750 ml steel bottle')),
        TextField(controller: _c['description'], maxLines: 3, maxLength: 3000, decoration: _d('Description')),
        TextField(controller: _c['category'], decoration: _d('Category', fee != null && (fee['categories'] as List).isNotEmpty ? (fee['categories'] as List).take(3).join(', ') : null)), _gap(),
        TextField(controller: _c['specs'], maxLines: 3, maxLength: 3000, decoration: _d('Specifications', 'Size, material, colour, certifications…')),
        Row(children: [
          Expanded(child: TextField(controller: _c['targetPrice'], keyboardType: const TextInputType.numberWithOptions(decimal: true), decoration: _d('Target price (optional)'))), const SizedBox(width: 8),
          DropdownButton<String>(value: _cur, items: const [DropdownMenuItem(value: 'INR', child: Text('INR')), DropdownMenuItem(value: 'USD', child: Text('USD')), DropdownMenuItem(value: 'CNY', child: Text('CNY'))], onChanged: (v) => setState(() => _cur = v ?? _cur)),
        ]), _gap(),
        TextField(controller: _c['quantity'], decoration: _d('Quantity / MOQ', 'e.g. 5,000 pcs')), _gap(),
        TextField(controller: _c['destination'], decoration: _d('Destination', 'City, country')), _gap(),
        TextField(controller: _c['timeline'], decoration: _d('Timeline', 'e.g. samples in 3 weeks')), _gap(),
        SegmentedButton<String>(segments: [const ButtonSegment(value: 'STANDARD', label: Text('Standard')), ButtonSegment(value: 'EXPRESS', label: Text(fee != null && (fee['expressSurcharge'] ?? 0) > 0 ? 'Express +${inr(fee['expressSurcharge'])}' : 'Express'))],
            selected: {_urg}, onSelectionChanged: (s) { setState(() => _urg = s.first); _quote(); }), _gap(),
        const Text('Reference photos (up to 5)'),
        MediaPicker(files: _files, onChanged: (f) => setState(() => _files = f)), _gap(),
        if (widget.serviceType == 'SOURCE_PRODUCT') TextField(key: const Key('ps-ref'), controller: _c['referenceUrl'], keyboardType: TextInputType.url, decoration: _d('Reference link', 'https://example.com/product')),
        if (widget.serviceType == 'SOURCE_PRODUCT') _gap(),
        TextField(key: const Key('ps-email'), controller: _c['email'], keyboardType: TextInputType.emailAddress, decoration: _d('Email *')), _gap(),
        InputDecorator(decoration: _d('Mobile'), child: Text(_phone.isEmpty ? '—' : _phone)), _gap(),
        Card(key: const Key('ps-fee'), color: brand.withValues(alpha: .06), elevation: 0, child: Padding(padding: const EdgeInsets.all(16), child: freeUi
          ? Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              const Text('Fee', style: TextStyle(fontWeight: FontWeight.w700)),
              const SizedBox(height: 4),
              if (fee != null) Text('${inr(fee['total'] ?? fee['from'])} per request', style: const TextStyle(fontWeight: FontWeight.w600, color: brand)),
              Text(svc?['paymentsOpeningSoon'] == true || fee is Map ? 'Free for now' : 'Free', key: const Key('ps-free'), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
              Text(svc?['promo'] as String? ?? 'Payments opening soon — this request is free for now.', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
            ])
          : p == null ? const Text('Calculating the fee…') : Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          _row('Source a product', inr(p['libraryFee'] ?? p['total'])),
          if ((p['express'] ?? 0) > 0) _row('Express handling', inr(p['express'])),
          if ((p['gstPct'] ?? 0) > 0) _row('GST ${p['gstPct']}%', inr(p['gst'])),
          const Divider(),
          _row('Pay now', inr(p['total']), bold: true),
        ]))),
        if (_err != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_err!, key: const Key('ps-error'), style: const TextStyle(color: Colors.red))),
        const SizedBox(height: 12),
        FilledButton.icon(key: const Key('ps-pay'), onPressed: _busy || (!freeUi && p == null) ? null : _submit,
          icon: Icon(freeUi ? Icons.search : Icons.lock_outline),
          label: Text(_busy ? 'Sending…' : freeUi ? 'Submit request' : p == null ? 'Pay' : 'Pay ${inr(p['total'])} securely'),
          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52))),
        if (!freeUi) Padding(padding: const EdgeInsets.only(top: 8), child: Text('Payment opens Razorpay’s secure page in your browser. Come back to the app when done.', textAlign: TextAlign.center, style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant))),
      ]),
    );
  }
}

Widget _row(String k, String v, {bool bold = false}) => Padding(padding: const EdgeInsets.symmetric(vertical: 2), child: Row(children: [Expanded(child: Text(k, style: TextStyle(fontWeight: bold ? FontWeight.w700 : null))), Text(v, style: TextStyle(fontWeight: bold ? FontWeight.w700 : null))]));

class PremiumDetailScreen extends StatefulWidget {
  const PremiumDetailScreen({super.key, required this.api, required this.id, this.open = openExternal, this.payNow = false});
  final PortalApi api;
  final String id;
  final UrlOpener open;
  final bool payNow;
  @override
  State<PremiumDetailScreen> createState() => _PremiumDetailScreenState();
}

class _PremiumDetailScreenState extends State<PremiumDetailScreen> {
  Json? _r;
  String? _err;
  bool _busy = false;
  late final PremiumPayer _payer = PremiumPayer(widget.api, widget.open, (r) { if (mounted) setState(() => _r = r); });
  @override
  void initState() { super.initState(); _load().then((_) { if (widget.payNow && _r?['canPay'] == true) _pay('INITIAL'); }); }
  @override
  void dispose() { _payer.dispose(); super.dispose(); }
  Future<void> _load() async {
    try { final r = await widget.api.premiumGet(widget.id); if (mounted) setState(() { _r = r; _err = null; }); }
    on PortalError catch (e) { if (mounted) setState(() => _err = e.message); }
    catch (_) { if (mounted) setState(() => _err = 'Could not reach Source Easy.'); }
  }
  Future<void> _pay(String purpose) async {
    setState(() { _busy = true; _err = null; });
    try { await _payer.start(widget.id, purpose); }
    on PortalError catch (e) { if (mounted) setState(() => _err = e.message); }
    catch (_) { if (mounted) setState(() => _err = 'Could not start the payment. Try again.'); }
    finally { if (mounted) setState(() => _busy = false); }
  }
  Future<void> _check() async {
    setState(() => _busy = true);
    try { final s = await _payer.check(); if (mounted && s != null) toast(context, s == 'PAID' ? 'Payment received. Thank you!' : 'Payment not confirmed yet.'); } catch (_) {}
    finally { if (mounted) setState(() => _busy = false); }
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    final r = _r;
    return Scaffold(
      appBar: AppBar(title: Text('${r?['reference'] ?? 'Request'}')),
      body: r == null ? (_err != null ? ErrorRetry(_err!, _load) : const Center(child: CircularProgressIndicator())) : RefreshIndicator(onRefresh: _load, child: ListView(padding: const EdgeInsets.all(16), children: [
        Row(children: [Expanded(child: Text('${r['product']}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700))), Pill('${r['statusLabel']}', color: premiumStatusColor[r['status']] ?? brand)]),
        const SizedBox(height: 8),
        for (final e in [('Category', r['category']), ('Quantity', r['quantity']), ('Destination', r['destination']), ('Timeline', r['deadline']), ('Urgency', r['urgency'] == 'EXPRESS' ? 'Express' : 'Standard'),
            ('Fee', r['billingMode'] == 'free' || ((r['price'] as Map?)?['total'] ?? 0) == 0 ? (r['promo'] as String? ?? 'Free') : '${inr((r['price'] as Map?)?['total'])} per request${r['paid'] == true ? ' · paid' : ''}'), if (r['topup'] is Map) ('Top-up', '${inr((r['topup'] as Map)['total'])} · ${'${(r['topup'] as Map)['status']}'.toLowerCase()}')])
          if (e.$2 != null && '${e.$2}'.isNotEmpty) _row(e.$1, '${e.$2}'),
        if (r['specs'] != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text('${r['specs']}')),
        const SizedBox(height: 12),
        if (r['canPay'] == true) FilledButton.icon(key: const Key('pd-pay'), onPressed: _busy ? null : () => _pay('INITIAL'), icon: const Icon(Icons.lock_outline), label: Text('Pay ${inr((r['price'] as Map?)?['total'])}')),
        if (r['canPayTopup'] == true) FilledButton.icon(key: const Key('pd-topup'), onPressed: _busy ? null : () => _pay('TOPUP'), icon: const Icon(Icons.lock_outline), label: Text('Pay top-up ${inr((r['topup'] as Map)['total'])}')),
        if (_payer.pendingOrder != null) TextButton(key: const Key('pd-check'), onPressed: _busy ? null : _check, child: const Text('I have paid — check now')),
        if (r['canCancel'] == true) TextButton(onPressed: _busy ? null : () async { try { final x = await widget.api.premiumCancel(widget.id); setState(() => _r = x); } catch (_) {} }, child: const Text('Cancel request')),
        if (_err != null) Text(_err!, style: const TextStyle(color: Colors.red)),
        const SizedBox(height: 12),
        if (r['result'] is Map) Card(key: const Key('pd-result'), color: const Color(0xFF16A34A).withValues(alpha: .07), elevation: 0, child: Padding(padding: const EdgeInsets.all(16), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text((r['result'] as Map)['source'] == 'LIBRARY' ? 'Your supplier (from our library)' : 'Your supplier', style: const TextStyle(fontWeight: FontWeight.w700)),
          const SizedBox(height: 6),
          for (final k in [('Company', 'name'), ('Contact', 'contact'), ('Phone', 'phone'), ('Email', 'email'), ('WeChat', 'wechat'), ('Website', 'website'), ('City', 'city'), ('Address', 'address'), ('Products', 'products')])
            if ((r['result'] as Map)[k.$2] != null) Padding(padding: const EdgeInsets.symmetric(vertical: 2), child: SelectableText('${k.$1}: ${(r['result'] as Map)[k.$2]}')),
          if ((r['result'] as Map)['notes'] != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text('${(r['result'] as Map)['notes']}')),
          Text('Shared ${when(r['sharedAt'])}', style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant)),
        ])))
        else if (r['paid'] == true) Text('Supplier details will appear here once our team shares them. We also email you.', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
        ManufacturerCard(r['manufacturer']),
        if ((r['timeline'] as List?)?.isNotEmpty == true) ...[const SizedBox(height: 16), const Text('Timeline', style: TextStyle(fontWeight: FontWeight.w700)), Timeline(r['timeline'] as List)],
      ])),
    );
  }
}
