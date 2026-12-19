import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:source_easy_customer/screens/drop_ship.dart';
import 'package:source_easy_customer/screens/shipping.dart';

import 'dashboard_links_test.dart' show signedIn;
import 'fake_server.dart';

Map<String, dynamic> dropShip({String? tracking}) => {
      'id': 'D1', 'type': 'SHIPPING', 'reference': 'SH-2612-0007', 'kind': 'FREIGHT_ONLY', 'serviceType': 'CHINA_DROP_SHIP', 'status': 'SUBMITTED',
      'goods': 'LED strips', 'quantity': 50, 'unit': null, 'destCity': 'Chennai', 'createdAt': '2026-12-19T10:00:00Z', 'leadReference': null,
      'quoteWaiting': false, 'tracking': null, 'canCancel': true, 'canReply': false,
      'dropShip': {
        'sourcePlatform': 'Taobao', 'chinaTrackingNumber': tracking, 'chinaCourier': null, 'orderReference': null, 'markingCode': 'SE-ABC234', 'modePreference': 'BOTH',
        'warehouseReceivedAt': null, 'received': false, 'actualWeightKg': null, 'actualDimensionsCm': null,
        'warehouseConfigured': false, 'warehouse': null, 'canUpdateTracking': true,
      },
    };

void main() {
  testWidgets('China Drop & Ship form shows the marking code and the unconfigured-warehouse notice', (t) async {
    final (FakeServer s, session) = await signedIn();
    s.warehouse = {'configured': false, 'warehouse': null, 'markingCode': 'SE-ABC234', 'notice': 'x'};
    await t.pumpWidget(MaterialApp(home: NewDropShipScreen(api: session.api)));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('drop-warehouse-unconfigured')), findsOneWidget);
    expect(find.text('SE-ABC234'), findsOneWidget);
    expect(find.byKey(const Key('drop-copy-code')), findsOneWidget);
    expect(find.byKey(const Key('nd-platform')), findsOneWidget);
    await t.scrollUntilVisible(find.byKey(const Key('nd-send')), 300, scrollable: find.byType(Scrollable).first);
    expect(find.byKey(const Key('nd-send')), findsOneWidget);
  });

  testWidgets('China Drop & Ship form shows the configured warehouse address with copy buttons', (t) async {
    final (FakeServer s, session) = await signedIn();
    s.warehouse = {'configured': true, 'markingCode': 'SE-ABC234', 'notice': null, 'warehouse': {
      'warehouseName': 'TEST WH', 'contactName': 'TEST', 'chineseAddress': 'TEST 中文地址', 'englishAddress': 'TEST English', 'cityProvince': '', 'postalCode': '', 'phone': '', 'markingInstructions': ''}};
    await t.pumpWidget(MaterialApp(home: NewDropShipScreen(api: session.api)));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('drop-warehouse-unconfigured')), findsNothing);
    expect(find.text('TEST 中文地址'), findsOneWidget);
    expect(find.byKey(const Key('drop-copy-zh')), findsOneWidget);
  });

  testWidgets('drop-ship detail shows badge, platform, receipt status and the tracking update box', (t) async {
    final (FakeServer s, session) = await signedIn();
    s.ships.add(dropShip());
    await t.pumpWidget(MaterialApp(home: ShippingDetailScreen(api: session.api, id: 'D1', changes: const Stream.empty())));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('drop-badge')), findsOneWidget);
    expect(find.text('Taobao'), findsOneWidget);
    expect(find.text('Waiting for your parcel'), findsOneWidget);
    expect(find.byKey(const Key('dt-trk')), findsOneWidget);
    await t.enterText(find.byKey(const Key('dt-trk')), 'SF123456');
    await t.ensureVisible(find.byKey(const Key('dt-save')));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('dt-save')), warnIfMissed: true);
    await t.pumpAndSettle();
    expect(s.calls, contains('PATCH /api/portal/shipping-requests/D1/tracking'));
  });
}
