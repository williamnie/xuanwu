import { createElement, Fragment } from 'react';
import { storedLanguage, translate } from './translations.js';

// 模块级取词：模型文件、模块常量和组件都能直接用，不必走 React 上下文。
// 语言在页面加载时定下（localStorage → 浏览器语言 → 默认中文）；切换语言会整页重载，
// 所以模块常量里求过值的文案也能跟着换。
let active = null;

export function activeLanguage() {
  active ??= storedLanguage();
  return active;
}

export function tx(key, variables) {
  return translate(activeLanguage(), key, variables);
}

/** 在指定语言下求值（测试和需要固定语言的场景用）；结束后恢复原语言。 */
export function withLanguage(language, fn) {
  const previous = active;
  active = language;
  try {
    return fn();
  } finally {
    active = previous;
  }
}

/**
 * 整句文案里嵌 React 节点：模板里的 {name} 换成 values.name（可以是 <strong> 等元素），
 * 让英文按自己的语序排，不必把句子拆成碎片。
 */
export function txParts(key, values = {}) {
  const template = translate(activeLanguage(), key);
  const parts = template.split(/\{([a-zA-Z0-9_]+)\}/g).map((part, index) => (index % 2 ? (values[part] ?? `{${part}}`) : part));
  return createElement(Fragment, null, ...parts);
}
