import { describe, expect, test } from 'bun:test';
import { availableTranslationKeys, normalizeLanguage, translate } from './translations.js';
import { txParts, withLanguage } from './tx.js';

describe('frontend i18n resources', () => {
  test('normalizes supported locale variants', () => {
    expect(normalizeLanguage('en-GB')).toBe('en-US');
    expect(normalizeLanguage('zh-Hans')).toBe('zh-CN');
  });

  test('translates navigation and interpolated Work labels', () => {
    expect(translate('zh-CN', 'nav.commandCenter')).toBe('待我处理');
    expect(translate('en-US', 'nav.commandCenter')).toBe('Inbox');
    expect(translate('zh-CN', 'delivery.files', { count: 3 })).toBe('3 个文件');
  });

  test('keeps Chinese and English resource keys in parity', () => {
    expect(availableTranslationKeys('en-US')).toEqual(availableTranslationKeys('zh-CN'));
  });

  test('keeps placeholders identical across languages', () => {
    const names = text => [...String(text).matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(match => match[1]).sort();
    const mismatched = availableTranslationKeys('zh-CN')
      .filter(key => names(translate('zh-CN', key)).join() !== names(translate('en-US', key)).join());
    expect(mismatched).toEqual([]);
  });

  test('English copy contains no Chinese except the language names', () => {
    const allowed = new Set(['settings.chinese', 'sidebar.switchChinese']);
    const untranslated = availableTranslationKeys('en-US')
      .filter(key => !allowed.has(key) && /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/.test(translate('en-US', key)));
    expect(untranslated).toEqual([]);
  });

  test('fills sentence templates with React nodes in the active language order', () => {
    const node = withLanguage('en-US', () => txParts('onboarding.bind.connected', { channel: 'Telegram' }));
    expect(node.props.children.join('')).toBe("Telegram is connected. I'll reach you there.");
  });
});
