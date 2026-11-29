// 生成文件，勿手改：来源 docs/design/mobile-app/tokens.json，运行 node scripts/mobile-tokens.mjs。
// ignore_for_file: public_member_api_docs

import 'package:flutter/animation.dart';

abstract final class XwFonts {
  static const String sans = 'Plus Jakarta Sans';
  static const String mono = 'JetBrains Mono';
}

/// 字阶（逻辑像素）
abstract final class XwText {
  static const double cap = 12.0;
  static const double sub = 14.0;
  static const double body = 16.0;
  static const double say = 17.0;
  static const double h = 19.0;
  static const double hQueue = 21.0;
  static const double title = 30.0;
  static const double voice = 24.0;
}

/// 圆角
abstract final class XwRadius {
  static const double card = 22.0;
  static const double sheet = 28.0;
  static const double bubble = 20.0;
  static const double bubbleTail = 6.0;
  static const double inner = 16.0;
  static const double tool = 14.0;
  static const double pill = 999.0;
}

/// 控件尺寸
abstract final class XwSize {
  static const double control = 52.0;
  static const double touch = 44.0;
  static const double voice = 88.0;
}

/// 间距
abstract final class XwSpace {
  static const double gutter = 16.0;
  static const double cardPad = 18.0;
  static const double gap = 14.0;
}

/// 卡片阴影
abstract final class XwShadow {
  static const double y = 12.0;
  static const double blur = 32.0;
}

/// 队列卡片动效。
abstract final class XwMotion {
  static const swipeExit = Duration(milliseconds: 220);
  static const swipeEnter = Duration(milliseconds: 260);
  static const swipeFade = Duration(milliseconds: 120);
  static const swipeExitCurve = Cubic(0.4, 0.0, 1.0, 1.0);
  static const swipeEnterCurve = Cubic(0.2, 0.0, 0.0, 1.0);
}

/// 队列卡片手势与弹簧
abstract final class XwSwipe {
  static const double threshold = 0.35;
  static const double velocity = 800.0;
  static const double maxRotationDegrees = 12.0;
  static const double resistance = 0.18;
  static const double entryScale = 0.96;
  static const double springMass = 1.0;
  static const double springStiffness = 260.0;
  static const double springDamping = 24.0;
}

/// 一套主题的全部颜色。
class XwPalette {
  const XwPalette({
    required this.bg,
    required this.s1,
    required this.s2,
    required this.s3,
    required this.tabOn,
    required this.tx,
    required this.tx2,
    required this.tx3,
    required this.accent,
    required this.onAccent,
    required this.accentInk,
    required this.spark,
    required this.accentSoft,
    required this.wait,
    required this.waitSoft,
    required this.run,
    required this.runSoft,
    required this.onRun,
    required this.good,
    required this.bad,
    required this.badSoft,
    required this.me,
    required this.meTx,
    required this.scrim,
    required this.shadow,
  });

  final Color bg;
  final Color s1;
  final Color s2;
  final Color s3;
  final Color tabOn;
  final Color tx;
  final Color tx2;
  final Color tx3;
  final Color accent;
  final Color onAccent;
  final Color accentInk;
  final Color spark;
  final Color accentSoft;
  final Color wait;
  final Color waitSoft;
  final Color run;
  final Color runSoft;
  final Color onRun;
  final Color good;
  final Color bad;
  final Color badSoft;
  final Color me;
  final Color meTx;
  final Color scrim;
  final Color shadow;

  static const night = XwPalette(
    bg: Color(0xFF0B0C10),
    s1: Color(0xFF15171D),
    s2: Color(0xFF1F222B),
    s3: Color(0xFF262A35),
    tabOn: Color(0xFF1F222B),
    tx: Color(0xFFF3F1EA),
    tx2: Color(0xFFB3B7C2),
    tx3: Color(0xFF868B99),
    accent: Color(0xFFD4F25A),
    onAccent: Color(0xFF0B0C10),
    accentInk: Color(0xFFD4F25A),
    spark: Color(0xFFD4F25A),
    accentSoft: Color(0x29D4F25A),
    wait: Color(0xFFFFB547),
    waitSoft: Color(0x26FFB547),
    run: Color(0xFF93A6FF),
    runSoft: Color(0x2993A6FF),
    onRun: Color(0xFF0B0C10),
    good: Color(0xFF7EE0B5),
    bad: Color(0xFFFF8270),
    badSoft: Color(0x26FF8270),
    me: Color(0xFF262A35),
    meTx: Color(0xFFF3F1EA),
    scrim: Color(0x99000000),
    shadow: Color(0x80000000),
  );

  static const day = XwPalette(
    bg: Color(0xFFEEF0F3),
    s1: Color(0xFFFFFFFF),
    s2: Color(0xFFE6E9EE),
    s3: Color(0xFFDDE1E7),
    tabOn: Color(0xFFFFFFFF),
    tx: Color(0xFF101218),
    tx2: Color(0xFF454B59),
    tx3: Color(0xFF646A7A),
    accent: Color(0xFF101218),
    onAccent: Color(0xFFD4F25A),
    accentInk: Color(0xFF4A6500),
    spark: Color(0xFF8DB600),
    accentSoft: Color(0x2E8DB600),
    wait: Color(0xFF965700),
    waitSoft: Color(0x24D68A00),
    run: Color(0xFF3346C4),
    runSoft: Color(0x1A3346C4),
    onRun: Color(0xFFFFFFFF),
    good: Color(0xFF11744F),
    bad: Color(0xFFB93A28),
    badSoft: Color(0x1AB93A28),
    me: Color(0xFF101218),
    meTx: Color(0xFFF3F1EA),
    scrim: Color(0x59101218),
    shadow: Color(0x1F101218),
  );
}
