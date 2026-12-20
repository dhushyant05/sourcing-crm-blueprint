import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../api.dart';
import '../widgets.dart';
import 'requests.dart' show kv;

// Trackzy · China Drop & Ship (customer app). Buy on a Chinese platform, ship to our China warehouse, we deliver to India.
const dropPlatforms = ['Taobao', '1688', 'Alibaba', 'AliExpress', 'Pinduoduo', 'WeChat / Direct Supplier', 'Other'];
const dropPrefs = [('AIR', 'Air'), ('SEA', 'Sea'), ('BOTH', 'Quote both')];
bool isDropShip(Json r) => r['serviceType'] == 'CHINA_DROP_SHIP';
const dropUnconfigured = 'Our team will share our China warehouse address and your parcel marking code as soon as you submit your request.';

/// Official Trackzy logo (horizontal lockup: pin illustration + wordmark) on a white rounded tile.
class TrackzyLogo extends StatelessWidget {
  const TrackzyLogo({super.key, this.height = 48});
  final double height;
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
        decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(12), border: Border.all(color: const Color(0xFFE3E8EF))),
        child: Image.asset('assets/brand/trackzy-logo-wide.png', height: height, fit: BoxFit.contain, semanticLabel: 'Trackzy'),
      );
}

class DropBadge extends StatelessWidget {
  const DropBadge({super.key});
  @override
  Widget build(BuildContext context) => const Pill('Trackzy · China Drop & Ship', key: Key('drop-badge'));
}

/// China warehouse address + this customer's marking code, with copy buttons.
class WarehouseCard extends StatefulWidget {
  const WarehouseCard({super.key, required this.api, this.info});
  final PortalApi api;
  /// When given (from the request detail), it is shown instead of loading.
  final Json? info;
  @override
  State<WarehouseCard> createState() => _WarehouseCardState();
}

class _WarehouseCardState extends State<WarehouseCard> {
  Json? _w;
  @override
  void initState() {
    super.initState();
    if (widget.info != null) {
      _w = widget.info;
    } else {
      widget.api.chinaWarehouse().then((w) { if (mounted) setState(() => _w = w); }).catchError((_) {});
    }
  }

  Future<void> _copy(String text, String what) async {
    await Clipboard.setData(ClipboardData(text: text));
    if (mounted) toast(context, '$what copied');
  }

  @override
  Widget build(BuildContext context) {
    final w = _w;
    if (w == null) return const SizedBox.shrink();
    final code = '${w['markingCode'] ?? ''}';
    final configured = w['configured'] == true && w['warehouse'] is Map;
    final a = configured ? (w['warehouse'] as Map).cast<String, dynamic>() : <String, dynamic>{};
    String s(String k) => '${a[k] ?? ''}'.trim();
    final full = [if (s('contactName').isNotEmpty) '${s('contactName')} $code', s('warehouseName'), s('chineseAddress'), s('englishAddress'), [s('cityProvince'), s('postalCode')].where((x) => x.isNotEmpty).join(' '),
      if (s('phone').isNotEmpty) 'Tel: ${s('phone')}'].where((x) => x.isNotEmpty).join('\n');
    return Card(
      key: const Key('drop-warehouse'),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Row(children: [Icon(Icons.warehouse_outlined), SizedBox(width: 8), Text('Our China warehouse', style: TextStyle(fontWeight: FontWeight.w600))]),
          const SizedBox(height: 8),
          if (configured) ...[
            kv(context, 'Warehouse', s('warehouseName')), kv(context, 'Recipient', [s('contactName'), code].where((x) => x.isNotEmpty).join(' ')),
            kv(context, '中文地址', s('chineseAddress')), kv(context, 'Address (English)', s('englishAddress')),
            kv(context, 'City / province', s('cityProvince')), kv(context, 'Postal code', s('postalCode')), kv(context, 'Phone', s('phone')),
          ] else
            const Text(dropUnconfigured, key: Key('drop-warehouse-unconfigured')),
          const SizedBox(height: 8),
          Wrap(crossAxisAlignment: WrapCrossAlignment.center, spacing: 8, runSpacing: 4, children: [
            const Text('Your parcel marking code:'),
            Text(code, key: const Key('drop-marking-code'), style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
            OutlinedButton.icon(key: const Key('drop-copy-code'), onPressed: () => _copy(code, 'Marking code'), icon: const Icon(Icons.copy, size: 16), label: const Text('Copy code')),
            if (configured && s('chineseAddress').isNotEmpty)
              OutlinedButton.icon(key: const Key('drop-copy-zh'), onPressed: () => _copy('${s('chineseAddress')} ${s('contactName')} $code'.replaceAll('  ', ' '), 'Chinese address'),
                  icon: const Icon(Icons.copy, size: 16), label: const Text('Copy Chinese address')),
            if (configured) OutlinedButton.icon(key: const Key('drop-copy-full'), onPressed: () => _copy(full, 'Address'), icon: const Icon(Icons.copy, size: 16), label: const Text('Copy full address')),
          ]),
          if (configured)
            Padding(padding: const EdgeInsets.only(top: 6), child: Text(s('markingInstructions').isNotEmpty ? s('markingInstructions') : 'Write your marking code on the parcel and in the delivery address so we can match it to you.',
                style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant))),
        ]),
      ),
    );
  }
}

class NewDropShipScreen extends StatefulWidget {
  const NewDropShipScreen({super.key, required this.api});
  final PortalApi api;
  @override
  State<NewDropShipScreen> createState() => _NewDropShipScreenState();
}

class _NewDropShipScreenState extends State<NewDropShipScreen> {
  String? _platform;
  String _pref = 'BOTH';
  List<UploadFile> _files = [];
  bool _busy = false;
  String? _err;
  final _c = {for (final k in ['chinaTrackingNumber', 'chinaCourier', 'orderReference', 'goods', 'quantity', 'packages', 'weightKg', 'destCity', 'destPincode', 'destAddress', 'customerNote']) k: TextEditingController()};

  Future<void> _send() async {
    if (_platform == null) return setState(() => _err = 'Choose the platform you bought from.');
    if (_c['goods']!.text.trim().isEmpty) return setState(() => _err = 'Enter the product name and description.');
    if (_c['destCity']!.text.trim().isEmpty) return setState(() => _err = 'Delivery city is required.');
    setState(() { _busy = true; _err = null; });
    try {
      final r = await widget.api.createShipping({'kind': 'CHINA_DROP_SHIP', 'sourcePlatform': _platform!, 'modePreference': _pref,
        for (final e in _c.entries) if (e.value.text.trim().isNotEmpty) e.key: e.value.text.trim()}, _files);
      if (mounted) Navigator.pop(context, r);
    } on PortalError catch (e) { setState(() => _err = e.message); }
    catch (_) { setState(() => _err = 'Could not send. Check your connection and try again.'); }
    finally { if (mounted) setState(() => _busy = false); }
  }

  Widget _f(String k, String label, {TextInputType? type, int lines = 1}) => Padding(padding: const EdgeInsets.only(bottom: 12),
      child: TextField(key: Key('nd-$k'), controller: _c[k], keyboardType: type, maxLines: lines, decoration: InputDecoration(labelText: label, border: const OutlineInputBorder())));

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('China Drop & Ship')),
        body: ListView(padding: const EdgeInsets.all(16), children: [
          const Align(alignment: Alignment.centerLeft, child: TrackzyLogo(key: Key('trackzy-logo'), height: 64)),
          const SizedBox(height: 10),
          const Align(alignment: Alignment.centerLeft, child: DropBadge()),
          const SizedBox(height: 8),
          const Text('Buy from Taobao, 1688, Alibaba, or AliExpress — ship to our China warehouse and we’ll deliver it to India.'),
          const SizedBox(height: 12),
          WarehouseCard(api: widget.api),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(key: const Key('nd-platform'), initialValue: _platform, decoration: const InputDecoration(labelText: 'Platform bought from *', border: OutlineInputBorder()),
              items: [for (final p in dropPlatforms) DropdownMenuItem(value: p, child: Text(p))], onChanged: (v) => setState(() => _platform = v)),
          const SizedBox(height: 12),
          _f('chinaTrackingNumber', 'China tracking number (optional — add later)'),
          _f('chinaCourier', 'China courier (optional)'),
          _f('orderReference', 'Order / reference number (optional)'),
          _f('goods', 'Product name & description *', lines: 3),
          _f('quantity', 'Quantity', type: TextInputType.number),
          _f('packages', 'Boxes', type: TextInputType.number),
          _f('weightKg', 'Estimated weight (kg)', type: const TextInputType.numberWithOptions(decimal: true)),
          const Text('Shipping mode preference'),
          const SizedBox(height: 6),
          SegmentedButton<String>(key: const Key('nd-pref'), segments: [for (final p in dropPrefs) ButtonSegment(value: p.$1, label: Text(p.$2))],
              selected: {_pref}, onSelectionChanged: (s) => setState(() => _pref = s.first)),
          const SizedBox(height: 12),
          _f('destCity', 'Delivery city in India *'),
          _f('destPincode', 'PIN code', type: TextInputType.number),
          _f('destAddress', 'Delivery address', lines: 2),
          _f('customerNote', 'Special notes (fragile, battery/liquid, consolidate parcels…)', lines: 2),
          const Text('Product / order screenshot or photo (up to 5)'),
          MediaPicker(files: _files, onChanged: (f) => setState(() => _files = f)),
          if (_err != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_err!, key: const Key('nd-error'), style: const TextStyle(color: Colors.red))),
          const SizedBox(height: 12),
          FilledButton.icon(key: const Key('nd-send'), onPressed: _busy ? null : _send, icon: const Icon(Icons.send), label: Text(_busy ? 'Sending…' : 'Send China Drop & Ship request'), style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52))),
        ]),
      );
}

/// Detail section of a China Drop & Ship request: badge, platform, marking code, warehouse receipt and tracking update.
class DropShipDetailSection extends StatefulWidget {
  const DropShipDetailSection({super.key, required this.api, required this.r, required this.onChange});
  final PortalApi api;
  final Json r;
  final ValueChanged<Json> onChange;
  @override
  State<DropShipDetailSection> createState() => _DropShipDetailSectionState();
}

class _DropShipDetailSectionState extends State<DropShipDetailSection> {
  final _trk = TextEditingController(), _cour = TextEditingController(), _ref = TextEditingController();
  bool _busy = false;
  Json get _d => (widget.r['dropShip'] as Map?)?.cast<String, dynamic>() ?? <String, dynamic>{};
  @override
  void initState() { super.initState(); _fill(); }
  @override
  void didUpdateWidget(covariant DropShipDetailSection old) { super.didUpdateWidget(old); if (old.r != widget.r) _fill(); }
  void _fill() { _trk.text = '${_d['chinaTrackingNumber'] ?? ''}'; _cour.text = '${_d['chinaCourier'] ?? ''}'; _ref.text = '${_d['orderReference'] ?? ''}'; }
  @override
  void dispose() { _trk.dispose(); _cour.dispose(); _ref.dispose(); super.dispose(); }

  Future<void> _save() async {
    setState(() => _busy = true);
    try {
      final x = await widget.api.updateDropTracking('${widget.r['id']}', {'chinaTrackingNumber': _trk.text.trim(), 'chinaCourier': _cour.text.trim(), 'orderReference': _ref.text.trim()});
      widget.onChange(x);
      if (mounted) toast(context, 'Tracking saved');
    } on PortalError catch (e) { if (mounted) toast(context, e.message); }
    catch (_) { if (mounted) toast(context, 'Could not save. Check your connection.'); }
    finally { if (mounted) setState(() => _busy = false); }
  }

  @override
  Widget build(BuildContext context) {
    final d = _d;
    final pref = dropPrefs.where((p) => p.$1 == d['modePreference']).map((p) => p.$2).firstOrNull;
    return Column(key: const Key('drop-detail'), crossAxisAlignment: CrossAxisAlignment.start, children: [
      const Align(alignment: Alignment.centerLeft, child: DropBadge()),
      const SizedBox(height: 8),
      kv(context, 'Platform', d['sourcePlatform']),
      kv(context, 'Marking code', d['markingCode']),
      kv(context, 'China tracking', d['chinaTrackingNumber'] == null ? 'Not added yet' : [d['chinaTrackingNumber'], d['chinaCourier']].whereType<String>().join(' · ')),
      kv(context, 'Order reference', d['orderReference']),
      kv(context, 'Mode preference', pref),
      kv(context, 'China warehouse', d['received'] == true ? 'Received at our China warehouse' : 'Waiting for your parcel'),
      kv(context, 'Actual weight', d['actualWeightKg'] != null ? '${d['actualWeightKg']} kg' : null),
      kv(context, 'Dimensions', d['actualDimensionsCm'] != null ? '${d['actualDimensionsCm']} cm' : null),
      WarehouseCard(key: ValueKey('${d['warehouseConfigured']}'), api: widget.api, info: {'configured': d['warehouseConfigured'], 'warehouse': d['warehouse'], 'markingCode': d['markingCode']}),
      if (d['canUpdateTracking'] == true) Card(child: Padding(padding: const EdgeInsets.all(12), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(d['chinaTrackingNumber'] == null ? 'Add China tracking number' : 'Update China tracking number', style: const TextStyle(fontWeight: FontWeight.w600)),
        const SizedBox(height: 8),
        TextField(key: const Key('dt-trk'), controller: _trk, decoration: const InputDecoration(labelText: 'China tracking number', border: OutlineInputBorder())),
        const SizedBox(height: 8),
        TextField(key: const Key('dt-cour'), controller: _cour, decoration: const InputDecoration(labelText: 'China courier', border: OutlineInputBorder())),
        const SizedBox(height: 8),
        TextField(key: const Key('dt-ref'), controller: _ref, decoration: const InputDecoration(labelText: 'Order / reference number', border: OutlineInputBorder())),
        const SizedBox(height: 8),
        FilledButton(key: const Key('dt-save'), onPressed: _busy ? null : _save, child: Text(_busy ? 'Saving…' : 'Save tracking')),
      ]))),
    ]);
  }
}
