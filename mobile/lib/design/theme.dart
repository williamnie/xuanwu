import 'package:flutter/material.dart';

import 'tokens.g.dart';

/// 中文回落字体：Android 系统自带 CJK 字体，这里只给出常见名字，测试环境用 Noto Sans CJK SC。
const List<String> xwCjkFallback = ['PingFang SC', 'Noto Sans SC', 'Noto Sans CJK SC'];

/// 把 XwPalette 挂进 ThemeData；组件只通过 `context.xw` 取颜色，不写死色值。
class XwTheme extends ThemeExtension<XwTheme> {
  const XwTheme(this.palette);

  final XwPalette palette;

  @override
  XwTheme copyWith({XwPalette? palette}) => XwTheme(palette ?? this.palette);

  @override
  XwTheme lerp(XwTheme? other, double t) => t < 0.5 ? this : (other ?? this);
}

extension XwContext on BuildContext {
  XwPalette get xw => Theme.of(this).extension<XwTheme>()!.palette;
}

/// 可变字体需要显式给 wght 轴，否则 Flutter 只会合成粗体。
TextStyle xwText(
  double size, {
  FontWeight weight = FontWeight.w400,
  Color? color,
  double height = 1.5,
  bool mono = false,
  TextDecoration? decoration,
}) {
  return TextStyle(
    fontFamily: mono ? XwFonts.mono : XwFonts.sans,
    fontFamilyFallback: xwCjkFallback,
    fontSize: size,
    fontWeight: weight,
    fontVariations: [FontVariation('wght', weight.value.toDouble())],
    height: height,
    color: color,
    decoration: decoration,
    decorationColor: color,
  );
}

/// 夜（默认）与晨两套主题；跟随系统外观（ADR 第 5 节）。
ThemeData buildXwTheme(Brightness brightness) {
  final p = brightness == Brightness.dark ? XwPalette.night : XwPalette.day;
  final base = ThemeData(brightness: brightness, useMaterial3: true);
  return base.copyWith(
    scaffoldBackgroundColor: p.bg,
    colorScheme: base.colorScheme.copyWith(
      brightness: brightness,
      primary: p.accent,
      onPrimary: p.onAccent,
      surface: p.bg,
      onSurface: p.tx,
      secondary: p.run,
      onSecondary: p.onRun,
      error: p.bad,
    ),
    textTheme: base.textTheme.apply(fontFamily: XwFonts.sans, bodyColor: p.tx, displayColor: p.tx),
    splashFactory: InkRipple.splashFactory,
    extensions: [XwTheme(p)],
  );
}
