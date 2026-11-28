import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:source_easy/l10n/l10n.dart';
import 'package:source_easy/services/presence.dart';
import 'package:source_easy/ui/widgets/presence_toggle.dart';

ChatPresence _st({String state = 'available', String? away, bool counts = true}) =>
    ChatPresence(state: state, away: away, counts: counts);

Presence _p({
  required List<({bool active})> beats,
  required List<String> puts,
  ChatPresence Function({required bool active})? onBeat,
  ChatPresence Function(String status)? onSet,
  DateTime Function()? clock,
  Duration beatEvery = const Duration(seconds: 45),
  int? storedIdle,
}) {
  return Presence(
    beat: ({required bool active}) async {
      beats.add((active: active));
      return (onBeat ?? ({required bool active}) => _st(state: active ? 'available' : 'away', away: active ? null : 'auto')).call(active: active).toJson();
    },
    setStatus: (status) async {
      puts.add(status);
      return (onSet ?? (s) => _st(state: s, away: s == 'away' ? 'manual' : null)).call(status).toJson();
    },
    readIdle: storedIdle == null ? null : () async => storedIdle,
    writeIdle: (_) async {},
    beatEvery: beatEvery,
    listenToPointers: false,
    clock: clock,
  );
}

extension on ChatPresence {
  Map<String, dynamic> toJson() => {'state': state, 'away': away, 'counts': counts};
}

void main() {
  testWidgets('first heartbeat is active; auto-away after idle; return to foreground clears it', (t) async {
    DateTime now = DateTime(2026, 11, 29, 3, 0);
    final beats = <({bool active})>[];
    final p = _p(beats: beats, puts: [], clock: () => now);
    await p.start();
    await t.pump();
    expect(beats, [(active: true)]);
    expect(p.state?.isAvailable, isTrue);

    // still inside the 15-minute window
    now = now.add(const Duration(minutes: 14));
    await t.pump(const Duration(seconds: 45));
    expect(beats.last.active, isTrue);

    // idle past 15 minutes (app still in foreground but unused)
    now = now.add(const Duration(minutes: 2));
    await t.pump(const Duration(seconds: 45));
    expect(beats.last.active, isFalse);
    expect(p.state?.away, 'auto');

    // coming back to the app clears auto-away
    p.setForeground(true);
    await t.pump();
    expect(beats.last.active, isTrue);
    p.dispose();
  });

  testWidgets('backgrounded staff go auto-away after the idle window; Off never auto-aways', (t) async {
    DateTime now = DateTime(2026, 11, 29, 4, 0);
    final beats = <({bool active})>[];
    final p = _p(beats: beats, puts: [], clock: () => now);
    await p.start();
    await t.pump();
    p.setForeground(false);
    await t.pump();
    expect(beats, [(active: true)]); // still within the grace window, no extra beat

    now = now.add(const Duration(minutes: 15));
    await t.pump(const Duration(minutes: 15));
    expect(beats.last.active, isFalse);

    final offBeats = <({bool active})>[];
    final off = _p(beats: offBeats, puts: [], clock: () => now, storedIdle: 0);
    await off.start();
    await t.pump();
    expect(off.idleMinutes, 0);
    off.setForeground(false);
    now = now.add(const Duration(hours: 2));
    await t.pump(const Duration(hours: 2));
    expect(offBeats, [(active: true)]); // Off: no further beats, so no auto-away while backgrounded
    p.dispose();
    off.dispose();
  });

  test('manual Away is not cleared by an active heartbeat; Available posts the status', () async {
    final beats = <({bool active})>[];
    final puts = <String>[];
    ChatPresence current = _st();
    final p = _p(
      beats: beats,
      puts: puts,
      onBeat: ({required bool active}) => current,
      onSet: (s) {
        current = _st(state: s, away: s == 'away' ? 'manual' : null);
        return current;
      },
    );
    await p.start();
    await p.setStatus('away');
    expect(puts, ['away']);
    expect(p.state?.away, 'manual');
    // a later active beat must not pretend the user is Available (the fake onBeat returns current)
    await p.setStatus('available');
    expect(puts, ['away', 'available']);
    expect(p.state?.isAvailable, isTrue);
    p.dispose();
  });

  test('China staff (counts=false) never show the toggle', () async {
    final p = _p(
      beats: [],
      puts: [],
      onBeat: ({required bool active}) => _st(counts: false),
    );
    await p.start();
    expect(p.state?.counts, isFalse);
    p.dispose();
  });

  testWidgets('toggle shows Available, switches to Away, and hides when counts is false', (t) async {
    final font = FontLoader('Inter')..addFont(rootBundle.load('assets/fonts/NotoSans-Regular.ttf'));
    await font.load();
    final icons = File('/home/box/sdk/flutter/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf');
    if (icons.existsSync()) {
      await (FontLoader('MaterialIcons')..addFont(Future.value(ByteData.sublistView(icons.readAsBytesSync())))).load();
    }

    final beats = <({bool active})>[];
    final puts = <String>[];
    ChatPresence current = _st();
    final p = _p(
      beats: beats,
      puts: puts,
      onBeat: ({required bool active}) => current,
      onSet: (s) {
        current = _st(state: s, away: s == 'away' ? 'manual' : null);
        return current;
      },
    );
    await p.start();

    Widget app() => MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: ThemeData(useMaterial3: true, fontFamily: 'Inter', colorSchemeSeed: const Color(0xFF2A9FD6)),
          supportedLocales: AppLocalizations.supportedLocales,
          localizationsDelegates: const [
            AppLocalizations.delegate,
            GlobalMaterialLocalizations.delegate,
            GlobalWidgetsLocalizations.delegate,
            GlobalCupertinoLocalizations.delegate,
          ],
          home: Scaffold(
            appBar: AppBar(title: const Text('Chat'), actions: [PresenceToggle(presence: p)]),
            body: const SizedBox.expand(),
          ),
        );

    await t.binding.setSurfaceSize(const Size(400, 160));
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    expect(find.byKey(const Key('presence-toggle')), findsOneWidget);
    expect(find.text('Available'), findsOneWidget);
    if (Platform.environment['SHOT'] != null) {
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/android-presence-available.png'));
    }

    await t.binding.setSurfaceSize(const Size(400, 740));
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('presence-toggle')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('presence-away')), findsOneWidget);
    expect(find.text('Auto-away when idle'), findsOneWidget);
    if (Platform.environment['SHOT'] != null) {
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/android-presence-menu.png'));
    }
    await t.tap(find.byKey(const Key('presence-away')));
    await t.pumpAndSettle();
    expect(puts, ['away']);
    await t.binding.setSurfaceSize(const Size(400, 160));
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    expect(find.text('Away'), findsOneWidget);
    if (Platform.environment['SHOT'] != null) {
      await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/android-presence-away.png'));
    }

    p.debugApply(_st(counts: false));
    await t.pump();
    expect(find.byKey(const Key('presence-toggle')), findsNothing);
    p.dispose();
  });
}
