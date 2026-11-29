import '../../l10n/web_strings.dart';
import 'package:flutter/material.dart';

import '../../l10n/codes.dart';

import '../../l10n/l10n.dart';
import 'package:provider/provider.dart';

import '../../data/models/models.dart';
import '../../services/session.dart';
import '../widgets/language_switch.dart';
import '../widgets/common.dart';
import '../widgets/delete_lead.dart' show tDel;
import 'lead_detail_screen.dart';

const pipelineStages = ['NEW', 'ASSIGNED', 'SOURCING', 'QUOTED', 'APPROVED', 'SHIPPING', 'DELIVERED', 'WON', 'COMPLETED', 'LOST'];
/// Closed = delivered/completed, lost or closed permanently: never counted as open.
const closedStatuses = ['COMPLETED', 'LOST', 'CLOSED', 'DELIVERED'];
bool isOpenLead(Lead l) => !closedStatuses.contains(l.status);

Map<String, int> pipelineCounts(List<Lead> leads) {
  final m = {for (final s in pipelineStages) s: 0};
  for (final l in leads) {
    m[l.status] = (m[l.status] ?? 0) + 1;
  }
  return m;
}

class DashboardScreen extends StatefulWidget {
  const DashboardScreen({super.key});
  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> {
  late Future<List<Lead>> _f;
  @override
  void initState() {
    super.initState();
    _f = context.read<Session>().repo.leads();
    _ses = context.read<Session>()..lastChange.addListener(_onChange);
  }

  late final Session _ses;
  void _onChange() { final c = _ses.lastChange.value; if (mounted && c != null && c['type'] == 'lead') _reload(); }
  @override
  void dispose() { _ses.lastChange.removeListener(_onChange); super.dispose(); }

  void _showList(String title, List<Lead> list) {
    showModalBottomSheet(context: context, isScrollControlled: true, builder: (c) => SafeArea(
      child: ConstrainedBox(constraints: BoxConstraints(maxHeight: MediaQuery.of(c).size.height * 0.7),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(key: const Key('dash-list'), title: Text('$title (${list.length})', style: Theme.of(c).textTheme.titleMedium)),
          if (list.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Text(tDel(c, 'No leads', '暂无线索'))),
          Flexible(child: ListView(shrinkWrap: true, children: [
            for (final l in list) ListTile(key: Key('dash-item-${l.id}'),
              title: Text(l.leadRef ?? l.name), subtitle: Text(l.productInterest ?? l.name, maxLines: 1, overflow: TextOverflow.ellipsis),
              trailing: Text(codeLabel(c, l.status)),
              onTap: () { Navigator.pop(c); Navigator.push(context, MaterialPageRoute(builder: (_) => LeadDetailScreen(leadId: l.id))); }),
          ])),
        ]))));
  }

  void _reload() => setState(() => _f = context.read<Session>().repo.leads());

  @override
  Widget build(BuildContext context) {
    final s = context.watch<Session>();
    final t = Theme.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(context.l10n.dashboard), actions: const [LanguageSwitch()]),
      body: RefreshIndicator(
        onRefresh: () async => _reload(),
        child: AsyncView<List<Lead>>(
          future: _f,
          onRetry: _reload,
          builder: (c, leads) {
            final counts = pipelineCounts(leads);
            final active = leads.where(isOpenLead).length;
            final done = leads.where((l) => l.status == 'COMPLETED' || l.status == 'DELIVERED').toList();
            return ListView(padding: const EdgeInsets.all(16), children: [
              Text(context.l10n.helloName(s.displayName ?? ''), style: t.textTheme.titleLarge),
              Text(s.role.label, style: t.textTheme.bodyMedium),
              const SizedBox(height: 16),
              Row(children: [
                _Kpi(context.l10n.kpiActiveLeads, '$active', Icons.trending_up,
                    onTap: () => _showList(context.l10n.kpiActiveLeads, leads.where(isOpenLead).toList())),
                _Kpi(codeLabel(context, 'COMPLETED'), '${done.length}', Icons.task_alt,
                    onTap: () => _showList(codeLabel(context, 'COMPLETED'), done)),
                _Kpi(context.l10n.kpiPendingSync, '${s.pendingOps}', Icons.sync),
              ]),
              if (leads.any((l) => l.unassignedIndia)) Padding(padding: const EdgeInsets.only(top: 12), child: Card(key: const Key('dash-unassigned'), color: t.colorScheme.tertiaryContainer,
                  child: ListTile(leading: Text('${leads.where((l) => l.unassignedIndia).length}', style: t.textTheme.headlineSmall?.copyWith(color: t.colorScheme.onTertiaryContainer)),
                      title: Text(context.l10n.ownerDash, style: TextStyle(color: t.colorScheme.onTertiaryContainer)), trailing: const Icon(Icons.chevron_right),
                      onTap: () => _showList(context.l10n.ownerUnassigned, leads.where((l) => l.unassignedIndia).toList())))),
              Builder(builder: (_) {
                final sa = s.role.code == 'SUPER_ADMIN', side = s.role.code.startsWith('CHINA') ? 'CHINA' : 'INDIA';
                final back = leads.where((l) => l.sendBack != null && (sa || l.sendBack!['side'] == side)).toList();
                if (back.isEmpty) return const SizedBox.shrink();
                return Padding(padding: const EdgeInsets.only(top: 12), child: Card(key: const Key('dash-returned'), color: t.colorScheme.tertiaryContainer,
                  child: ListTile(leading: Text('${back.length}', style: t.textTheme.headlineSmall?.copyWith(color: t.colorScheme.onTertiaryContainer)),
                      title: Text(tw(context, 'sb.dash'), style: TextStyle(color: t.colorScheme.onTertiaryContainer)), trailing: const Icon(Icons.chevron_right),
                      onTap: () => _showList(tw(context, 'sb.dashLabel'), back))));
              }),
              const SizedBox(height: 24),
              Text(context.l10n.pipeline, style: t.textTheme.titleMedium),
              const SizedBox(height: 12),
              Wrap(spacing: 8, runSpacing: 8, children: [
                for (final st in pipelineStages.where((st) => !closedStatuses.contains(st)))
                  _StageTile(label: codeLabel(context, st), count: counts[st]!, color: statusColor(context, st),
                      onTap: () => _showList(codeLabel(context, st), leads.where((l) => l.status == st).toList()), stageKey: 'stage-$st'),
              ]),
            ]);
          },
        ),
      ),
    );
  }
}

class _Kpi extends StatelessWidget {
  const _Kpi(this.label, this.value, this.icon, {this.onTap});
  final String label, value;
  final IconData icon;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context);
    return Expanded(
        child: Card(clipBehavior: Clip.antiAlias, color: t.colorScheme.primaryContainer,
          child: InkWell(onTap: onTap, child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Icon(icon, color: t.colorScheme.onPrimaryContainer),
              const SizedBox(height: 8),
              Text(value, style: t.textTheme.headlineSmall?.copyWith(color: t.colorScheme.onPrimaryContainer, fontWeight: FontWeight.w700)),
              Text(label, style: t.textTheme.bodySmall?.copyWith(color: t.colorScheme.onPrimaryContainer)),
            ]),
          )),
        ),
      );
  }
}

class _StageTile extends StatelessWidget {
  const _StageTile({required this.label, required this.count, required this.color, required this.onTap, required this.stageKey});
  final String label, stageKey;
  final int count;
  final Color color;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context);
    final w = (MediaQuery.sizeOf(context).width - 48) / 2;
    return SizedBox(
      width: w,
      child: Material(
        color: count > 0 ? color.withValues(alpha: 0.12) : t.cardTheme.color,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: BorderSide(color: t.dividerColor)),
        child: InkWell(
          key: Key(stageKey),
          borderRadius: BorderRadius.circular(16),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(14, 14, 14, 12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('$count', style: t.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700, color: count > 0 ? color : t.colorScheme.onSurface)),
              const SizedBox(height: 2),
              Text(label, style: t.textTheme.bodySmall, maxLines: 1, overflow: TextOverflow.ellipsis),
            ]),
          ),
        ),
      ),
    );
  }
}
