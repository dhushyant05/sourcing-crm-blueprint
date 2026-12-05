import 'package:flutter/material.dart';

import '../api.dart';
import '../background_alerts.dart';
import '../push.dart';
import '../widgets.dart';

/// Notification preferences. Phone alerts work without Firebase: the app checks for new alerts about every 15 minutes in
/// the background (and straight away when it is open); where Firebase push is configured it is used as well.
class AlertsScreen extends StatefulWidget {
  const AlertsScreen({super.key, required this.api, this.push});
  final PortalApi api;
  final PushService? push;
  @override
  State<AlertsScreen> createState() => _AlertsScreenState();
}

class _AlertsScreenState extends State<AlertsScreen> {
  Json? _p;
  String? _err;
  bool _phoneAllows = true;
  @override
  void initState() { super.initState(); _load(); NotificationPermission.enabled().then((v) { if (mounted) setState(() => _phoneAllows = v); }); }
  Future<void> _load() async {
    try { final p = await widget.api.notificationPrefs(); if (mounted) setState(() { _p = p; _err = null; }); }
    catch (e) { if (mounted) setState(() => _err = e is PortalError ? e.message : 'Could not reach Source Easy.'); }
  }

  Future<void> _set({bool? email, bool? push}) async {
    try { final p = await widget.api.setNotificationPrefs(email: email, push: push); if (mounted) setState(() => _p = p); }
    catch (e) { if (mounted) toast(context, e is PortalError ? e.message : 'Could not save'); }
  }

  @override
  Widget build(BuildContext context) {
    final p = _p;
    if (p == null) return _err != null ? ErrorRetry(_err!, _load) : const Center(child: CircularProgressIndicator());
    return ListView(padding: const EdgeInsets.all(16), children: [
      Text('Alerts', style: Theme.of(context).textTheme.titleLarge),
      const SizedBox(height: 8),
      const Text('We tell you when a quote is ready, an order is confirmed, or a shipment moves. Messages never include passwords.'),
      const SizedBox(height: 12),
      SwitchListTile(key: const Key('pref-email'), value: p['email'] == true, onChanged: (v) => _set(email: v), title: const Text('Email updates'),
          subtitle: Text(p['emailAvailable'] == true ? 'Sent to the email on your account.' : 'Email updates are not switched on yet. Your choice is saved for when they are.')),
      SwitchListTile(key: const Key('pref-push'), value: p['push'] == true, onChanged: (v) => _set(push: v), title: const Text('App notifications'),
          subtitle: ListenableBuilder(listenable: widget.push ?? ValueNotifier(0), builder: (_, _) => Text(
              widget.push?.status == PushStatus.registered || widget.push?.status == PushStatus.permissionDenied ? widget.push!.label
                  : 'Alerts appear on this phone within about 15 minutes, even when the app is closed (straight away while it is open).', key: const Key('push-status')))),
      if (!_phoneAllows) Card(key: const Key('notif-blocked'), color: Theme.of(context).colorScheme.errorContainer, child: ListTile(
        leading: const Icon(Icons.notifications_off_outlined),
        title: const Text('Notifications are blocked for this app'),
        subtitle: const Text('Allow them in your phone settings to get alerts.'),
        trailing: TextButton(onPressed: NotificationPermission.openSettings, child: const Text('Open settings')),
      )),
      const SizedBox(height: 8),
      Card(key: const Key('bg-tip'), elevation: 0, child: Padding(padding: const EdgeInsets.all(12), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [const Icon(Icons.battery_saver_outlined, size: 20), const SizedBox(width: 8), Text('Not getting alerts?', style: Theme.of(context).textTheme.titleSmall)]),
        const SizedBox(height: 6),
        const Text('Some phones (Xiaomi, Vivo, Oppo, Realme, Samsung battery saver) pause apps in the background to save battery. '
            'Open the app settings and allow background activity or Autostart for Source Easy, and set battery to "No restrictions".'),
        Align(alignment: Alignment.centerLeft, child: TextButton(key: const Key('bg-tip-settings'), onPressed: NotificationPermission.openSettings, child: const Text('Open app settings'))),
      ]))),
    ]);
  }
}
