import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:source_easy_customer/api.dart';
import 'package:source_easy_customer/screens/marketplace.dart';

Json prod(String id, String title) => {'id': id, 'slug': 's-$id', 'title': title, 'images': [], 'price': {'amounts': {'INR': {'min': 120, 'max': 150}}}, 'moq': 300, 'unit': 'pcs'};

http.Response j(Object b, [int s = 200]) => http.Response(jsonEncode(b), s, headers: {'content-type': 'application/json'});

PortalApi apiWith({required bool enabled, int aiStatus = 200, List<String>? hits, List<Object?>? bodies}) => PortalApi(baseUrl: 'https://sourceeasy.test', client: MockClient((r) async {
  final p = r.url.path;
  hits?.add('${r.method} $p');
  if (p == '/api/search/ai/status') return j({'enabled': enabled, 'rag': enabled, 'examples': ['steel bottles under ₹200 MOQ 500', 'bamboo boards']});
  if (p == '/api/search/ai/suggest') return j({'enabled': true, 'data': [{'type': 'product', 'label': 'Steel bottle 750ml', 'slug': 'steel-bottle'}]});
  if (p == '/api/search/ai') {
    bodies?.add(jsonDecode(r.body));
    if (aiStatus != 200) return j({'error': 'x'}, aiStatus);
    return j({'enabled': true, 'aiUsed': true, 'fallback': null, 'understood': 'stainless steel bottles under INR 200', 'chips': [{'kind': 'keyword', 'label': 'bottle'}, {'kind': 'price', 'label': 'under ₹200'}], 'refinements': ['insulated bottle'], 'data': [prod('1', 'AI Steel Bottle')], 'total': 1});
  }
  if (p == '/api/public/catalog/products') return j({'data': [prod('2', r.url.queryParameters['q'] == null ? 'Plain Home Product' : 'Plain Keyword Bottle')], 'total': 1, 'limit': 48, 'offset': 0});
  if (p == '/api/public/catalog/banners') return j({'data': [], 'direction': 'LTR', 'intervalSeconds': 5});
  if (p == '/api/public/trending-videos' || p == '/api/public/greetings') return j({'data': []});
  return http.Response('', 404);
}));

Future<void> pumpTab(WidgetTester t, PortalApi api) async {
  await t.pumpWidget(MaterialApp(home: Scaffold(body: MarketplaceTab(api: api))));
  await t.pump(const Duration(milliseconds: 100)); await t.pump(const Duration(milliseconds: 100));
}

void main() {
  testWidgets('AI disabled: plain search bar, no AI call on submit', (t) async {
    final hits = <String>[];
    await pumpTab(t, apiWith(enabled: false, hits: hits));
    expect(find.byIcon(Icons.auto_awesome), findsNothing);
    expect(find.text('Search products'), findsOneWidget);
    await t.enterText(find.byType(TextField), 'steel bottle');
    await t.testTextInput.receiveAction(TextInputAction.search);
    await t.pump(const Duration(milliseconds: 100)); await t.pump(const Duration(milliseconds: 100));
    expect(hits, isNot(contains('POST /api/search/ai')));
    expect(find.text('Plain Keyword Bottle'), findsOneWidget);
  });

  testWidgets('AI enabled: sparkle, example prompt, AI results with understood summary, chips and refinements', (t) async {
    final bodies = <Object?>[];
    await pumpTab(t, apiWith(enabled: true, bodies: bodies));
    expect(find.byIcon(Icons.auto_awesome), findsOneWidget);
    expect(find.text('steel bottles under ₹200 MOQ 500'), findsOneWidget);
    await t.enterText(find.byType(TextField), 'steel bottles under 200');
    await t.pump(const Duration(milliseconds: 300)); await t.pump();
    expect(find.text('Steel bottle 750ml'), findsOneWidget); // typeahead
    await t.testTextInput.receiveAction(TextInputAction.search);
    await t.pump(const Duration(milliseconds: 100)); await t.pump(const Duration(milliseconds: 100));
    await t.pump(const Duration(milliseconds: 400)); // a late typeahead reply must not reopen the list
    expect(find.text('Steel bottle 750ml'), findsNothing);
    expect((bodies.single as Map)['q'], 'steel bottles under 200');
    expect(find.text('AI Steel Bottle'), findsOneWidget);
    expect(find.byKey(const Key('ai-understood')), findsOneWidget);
    expect(find.text('under ₹200'), findsOneWidget);
    expect(find.text('insulated bottle'), findsOneWidget);
  });

  testWidgets('AI endpoint failure or rate limit falls back to the plain search', (t) async {
    for (final code in [500, 429]) {
      await pumpTab(t, apiWith(enabled: true, aiStatus: code));
      await t.enterText(find.byType(TextField), 'steel bottle');
      await t.testTextInput.receiveAction(TextInputAction.search);
      await t.pump(const Duration(milliseconds: 100)); await t.pump(const Duration(milliseconds: 100));
      await t.pumpAndSettle(); expect(find.text('Steel bottle 750ml'), findsNothing); expect(find.text('Plain Keyword Bottle'), findsOneWidget, reason: 'status $code');
      expect(find.byKey(const Key('ai-understood')), findsNothing);
      expect(find.textContaining('AI search is unavailable'), findsOneWidget);
    }
  });
}
