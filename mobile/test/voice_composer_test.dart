import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xuanwu_mobile/design/theme.dart';
import 'package:xuanwu_mobile/features/voice/voice_composer.dart';
import 'package:xuanwu_mobile/state/voice_state.dart';
import 'voice_state_test.dart' show FakeVoice;

void main() {
  late FakeVoice voice;
  late List<String> sent;
  Future<void> pump(WidgetTester tester, {bool fail = false}) async {
    voice=FakeVoice();sent=[];
    tester.view..physicalSize=const Size(390,844)..devicePixelRatio=1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ProviderScope(overrides:[voiceInputProvider.overrideWithValue(voice)], child: MaterialApp(theme:buildXwTheme(Brightness.dark),
      home:Scaffold(body:Align(alignment:Alignment.bottomCenter,child:VoiceComposer(hint:'对玄武说点什么',onSubmit:(text) {if(fail)throw Exception('offline');sent.add(text);}))))));
  }
  testWidgets('empty composer is a mic, text composer sends typed text', (tester) async {
    await pump(tester);
    expect(find.byTooltip('按住说话'), findsOneWidget);
    await tester.enterText(find.byType(TextField),'用键盘说');await tester.pump();
    expect(find.byTooltip('发送'),findsOneWidget);
    await tester.tap(find.byTooltip('发送'));await tester.pump();
    expect(sent,['用键盘说']);
  });
  testWidgets('hold shows live transcript, release sends final text exactly once', (tester) async {
    await pump(tester);
    final gesture=await tester.startGesture(tester.getCenter(find.byTooltip('按住说话')));
    await tester.pump(const Duration(milliseconds:600));await tester.pump();
    voice.words!('实时转写');await tester.pump();
    expect(find.text('实时转写'),findsOneWidget);
    await gesture.up();await tester.pumpAndSettle();
    expect(sent,['最后的完整一句']);expect(find.byType(VoiceOverlay),findsNothing);
  });
  testWidgets('slide up cancels without sending', (tester) async {
    await pump(tester);
    final gesture=await tester.startGesture(tester.getCenter(find.byTooltip('按住说话')));
    await tester.pump(const Duration(milliseconds:600));await tester.pump();
    voice.words!('不要发');await gesture.moveBy(const Offset(0,-90));await tester.pump();
    expect(find.text('松开取消'),findsOneWidget);
    await gesture.up();await tester.pumpAndSettle();
    expect(sent,isEmpty);expect(find.byType(VoiceOverlay),findsNothing);
  });
  testWidgets('failed send preserves transcription in keyboard input', (tester) async {
    await pump(tester,fail:true);
    final gesture=await tester.startGesture(tester.getCenter(find.byTooltip('按住说话')));
    await tester.pump(const Duration(milliseconds:600));await tester.pump();
    await gesture.up();await tester.pumpAndSettle();
    expect(find.text('最后的完整一句'),findsOneWidget);expect(sent,isEmpty);
  });
}
