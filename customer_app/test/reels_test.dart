import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:source_easy_customer/api.dart';
import 'package:source_easy_customer/reels.dart';

Json reel(String id, {Object? price}) => {
  'id': id, 'title': 'TEST $id', 'videoUrl': '/api/public/trending-videos/$id/video?v=x', 'posterUrl': null,
  'product': {'id': 'p$id', 'slug': 'lamp-$id', 'title': 'Desk Lamp $id', 'price': price ?? {'amounts': {'INR': {'min': null, 'max': null}}}, 'moq': 50, 'unit': 'pcs', 'image': null},
};

PortalApi apiWith(List<Json> reels, List<String> hits) => PortalApi(baseUrl: 'https://sourceeasy.test', client: MockClient((r) async {
  hits.add(r.url.path);
  if (r.url.path == '/api/public/trending-videos') return http.Response(jsonEncode({'data': reels}), 200, headers: {'content-type': 'application/json'});
  return http.Response('', 404);
}));

void main() {
  test('price only when public; absolute URLs from the API base', () {
    final api = apiWith([], []);
    expect(Reel(reel('1')).price, isNull);
    expect(Reel(reel('1')).moq, 'MOQ 50 pcs');
    expect(Reel(reel('2', price: {'amounts': {'INR': {'min': 1200, 'max': 1500}}})).price, '₹1,200 – ₹1,500');
    expect(absUrl(api, '/api/public/trending-videos/1/video?v=x'), 'https://sourceeasy.test/api/public/trending-videos/1/video?v=x');
  });

  testWidgets('strip is hidden when there are no reels', (t) async {
    final hits = <String>[];
    await t.pumpWidget(MaterialApp(home: Scaffold(body: ReelsStrip(api: apiWith([], hits), openProduct: (_, _) {}))));
    await t.pump(const Duration(milliseconds: 50)); await t.pump();
    expect(hits, contains('/api/public/trending-videos'));
    expect(find.text('Trending'), findsNothing);
  });

  testWidgets('strip shows reel cards; View product opens the linked product', (t) async {
    String? opened;
    await t.pumpWidget(MaterialApp(home: Scaffold(body: ListView(children: [
      ReelsStrip(api: apiWith([reel('1'), reel('2')], []), openProduct: (_, slug) => opened = slug),
    ]))));
    await t.pump(const Duration(milliseconds: 50)); await t.pump();
    expect(find.text('Trending'), findsOneWidget);
    expect(find.text('See all'), findsOneWidget);
    expect(find.text('Desk Lamp 1'), findsOneWidget);
    await t.tap(find.text('View product').first);
    expect(opened, 'lamp-1');
  });
}
