import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../services/session.dart';

// Trackzy · China Drop & Ship on the staff app. China staff receive an allowlist from the server
// (marking code, platform, China tracking, parcel details, warehouse receipt) — never customer identity or prices.
bool isDropShip(Map r) => r['serviceType'] == 'CHINA_DROP_SHIP';
bool _zh(BuildContext c) => Localizations.localeOf(c).languageCode == 'zh';
String dropLabel(BuildContext c) => _zh(c) ? 'Trackzy · 中国代收转运' : 'Trackzy · China Drop & Ship';

class DropBadge extends StatelessWidget {
  const DropBadge({super.key});
  @override
  Widget build(BuildContext context) => Container(
        key: const Key('drop-badge'),
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
        decoration: BoxDecoration(color: Theme.of(context).colorScheme.secondaryContainer, borderRadius: BorderRadius.circular(12)),
        child: Text(dropLabel(context), style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: Theme.of(context).colorScheme.onSecondaryContainer)),
      );
}

Widget _row(BuildContext context, String k, Object? v) {
  if (v == null || '$v'.isEmpty) return const SizedBox.shrink();
  return Padding(padding: const EdgeInsets.symmetric(vertical: 3), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
    SizedBox(width: 130, child: Text(k, style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant))),
    Expanded(child: Text('$v')),
  ]));
}

/// Drop & Ship parcel card + warehouse receipt form. [china] posts to the China route.
class DropShipStaffCard extends StatefulWidget {
  const DropShipStaffCard({super.key, required this.r, required this.china, required this.onSaved});
  final Map<String, dynamic> r;
  final bool china;
  final ValueChanged<Map<String, dynamic>> onSaved;
  @override
  State<DropShipStaffCard> createState() => _DropShipStaffCardState();
}

class _DropShipStaffCardState extends State<DropShipStaffCard> {
  late final _kg = TextEditingController(text: widget.r['actualWeightKg']?.toString() ?? '');
  late final _dims = TextEditingController(text: '${widget.r['actualDimensionsCm'] ?? ''}');
  late final _notes = TextEditingController(text: '${widget.r['warehouseNotes'] ?? ''}');
  bool _busy = false;
  String? _msg;
  @override
  void dispose() { _kg.dispose(); _dims.dispose(); _notes.dispose(); super.dispose(); }

  Future<void> _save(bool received) async {
    setState(() { _busy = true; _msg = null; });
    final kg = _kg.text.trim();
    final body = <String, dynamic>{
      'actualWeightKg': kg.isEmpty ? null : num.tryParse(kg),
      'actualDimensionsCm': _dims.text.trim().isEmpty ? null : _dims.text.trim(),
      'warehouseNotes': _notes.text.trim().isEmpty ? null : _notes.text.trim(),
      if (received) 'received': true,
    };
    try {
      final id = Uri.encodeComponent('${widget.r['id']}');
      final res = await context.read<Session>().repo.api.send('POST', widget.china ? '/api/china/shipping-requests/$id/warehouse' : '/api/shipping-requests/$id/warehouse', body: body);
      final n = ((res as Map)['data'] as Map).cast<String, dynamic>();
      widget.onSaved(n);
      if (mounted) setState(() => _msg = _zh(context) ? '已保存' : 'Saved.');
    } catch (e) {
      if (mounted) setState(() => _msg = '$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final r = widget.r, zh = _zh(context);
    final closed = ['REJECTED', 'CANCELLED'].contains(r['status']);
    final received = r['warehouseReceivedAt'] != null || r['received'] == true;
    return Card(
      key: const Key('drop-card'),
      margin: const EdgeInsets.symmetric(vertical: 8),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
            const DropBadge(),
            Text(received ? (zh ? '已到达中国仓库' : 'Received at China warehouse') : (zh ? '等待包裹到达中国仓库' : 'Not yet received at China warehouse'), style: Theme.of(context).textTheme.bodySmall),
          ]),
          const SizedBox(height: 6),
          _row(context, zh ? '唛头编码' : 'Marking code', r['warehouseMarkingCode']),
          _row(context, zh ? '购买平台' : 'Platform', r['sourcePlatform']),
          _row(context, zh ? '中国快递单号' : 'China tracking', [r['chinaTrackingNumber'], r['chinaCourier']].where((x) => x != null).join(' · ')),
          _row(context, zh ? '订单号' : 'Order reference', r['orderReference']),
          _row(context, zh ? '运输方式偏好' : 'Mode preference', r['modePreference'] == 'BOTH' ? (zh ? '空运和海运都报价' : 'Quote both') : r['modePreference']),
          _row(context, zh ? '实际重量 (kg)' : 'Actual weight (kg)', r['actualWeightKg']),
          _row(context, zh ? '尺寸 (cm)' : 'Dimensions (cm)', r['actualDimensionsCm']),
          _row(context, zh ? '仓库备注' : 'Warehouse notes', r['warehouseNotes']),
          if (!closed) ...[
            const SizedBox(height: 6),
            TextField(key: const Key('drop-kg'), controller: _kg, keyboardType: const TextInputType.numberWithOptions(decimal: true),
                decoration: InputDecoration(labelText: zh ? '实际重量 (kg)' : 'Actual weight (kg)', border: const OutlineInputBorder(), isDense: true)),
            const SizedBox(height: 8),
            TextField(key: const Key('drop-dims'), controller: _dims, decoration: InputDecoration(labelText: zh ? '尺寸 (cm)，如 40x30x25' : 'Dimensions (cm), e.g. 40x30x25', border: const OutlineInputBorder(), isDense: true)),
            const SizedBox(height: 8),
            TextField(key: const Key('drop-notes'), controller: _notes, decoration: InputDecoration(labelText: zh ? '仓库备注' : 'Warehouse notes', border: const OutlineInputBorder(), isDense: true)),
            const SizedBox(height: 8),
            Wrap(spacing: 8, runSpacing: 8, children: [
              if (!received) FilledButton(key: const Key('drop-receive'), onPressed: _busy ? null : () => _save(true), child: Text(zh ? '标记已到达中国仓库' : 'Mark received at China warehouse')),
              OutlinedButton(key: const Key('drop-save'), onPressed: _busy ? null : () => _save(false), child: Text(zh ? '保存仓库信息' : 'Save warehouse details')),
            ]),
            if (_msg != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(_msg!)),
          ],
        ]),
      ),
    );
  }
}

/// Settings → China warehouse address (super admin / India admin).
class ChinaWarehouseSettingsScreen extends StatefulWidget {
  const ChinaWarehouseSettingsScreen({super.key});
  @override
  State<ChinaWarehouseSettingsScreen> createState() => _ChinaWarehouseSettingsScreenState();
}

class _ChinaWarehouseSettingsScreenState extends State<ChinaWarehouseSettingsScreen> {
  static const _fields = [
    ('warehouseName', 'Warehouse name'), ('contactName', 'Recipient / contact name'), ('chineseAddress', 'Chinese address'), ('englishAddress', 'English address'),
    ('cityProvince', 'City / province'), ('postalCode', 'Postal code'), ('phone', 'Phone number'), ('markingInstructions', 'Marking instructions'),
  ];
  final _c = <String, TextEditingController>{};
  bool _configured = false, _busy = false, _loaded = false;
  String? _msg;

  @override
  void initState() {
    super.initState();
    for (final f in _fields) { _c[f.$1] = TextEditingController(); }
    _load();
  }

  Future<void> _load() async {
    try {
      final res = await context.read<Session>().repo.api.send('GET', '/api/settings/china-warehouse');
      final d = ((res as Map)['data'] as Map).cast<String, dynamic>();
      final w = (d['warehouse'] as Map?) ?? {};
      for (final f in _fields) { _c[f.$1]!.text = '${w[f.$1] ?? ''}'; }
      if (mounted) setState(() { _configured = d['configured'] == true; _loaded = true; });
    } catch (e) { if (mounted) setState(() { _msg = '$e'; _loaded = true; }); }
  }

  Future<void> _save() async {
    setState(() { _busy = true; _msg = null; });
    try {
      final res = await context.read<Session>().repo.api.send('PUT', '/api/settings/china-warehouse', body: {for (final f in _fields) f.$1: _c[f.$1]!.text.trim()});
      final d = ((res as Map)['data'] as Map).cast<String, dynamic>();
      if (mounted) setState(() { _configured = d['configured'] == true; _msg = 'Saved.'; });
    } catch (e) { if (mounted) setState(() => _msg = '$e'); }
    finally { if (mounted) setState(() => _busy = false); }
  }

  @override
  void dispose() { for (final c in _c.values) { c.dispose(); } super.dispose(); }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('China warehouse address')),
        body: !_loaded ? const Center(child: CircularProgressIndicator()) : ListView(key: const Key('cw-list'), padding: const EdgeInsets.all(16), children: [
          Text(_configured ? 'Configured. Logged-in customers see this address with their marking code.' : 'Not configured yet. Leave empty until the real warehouse address is known; customers are told our team will share it.'),
          const SizedBox(height: 12),
          for (final f in _fields) Padding(padding: const EdgeInsets.only(bottom: 10), child: TextField(key: Key('cw-${f.$1}'), controller: _c[f.$1],
              maxLines: f.$1.contains('Address') || f.$1 == 'markingInstructions' ? 3 : 1, decoration: InputDecoration(labelText: f.$2, border: const OutlineInputBorder()))),
          FilledButton(key: const Key('cw-save'), onPressed: _busy ? null : _save, child: const Text('Save warehouse address')),
          if (_msg != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_msg!)),
        ]),
      );
}
