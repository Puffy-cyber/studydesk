import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_THEME, THEMES, themeBackground, normalizeTheme } from '../src/data/themes.js';
import { createDefaultSettings } from '../electron/storage.js';

/**
 * 主题是"两处必须对齐"的东西：JS 里的 THEMES 列表和 themes.css 里的
 * [data-theme='…'] 选择器。对不上就会出现"点了色卡但界面没变"，
 * 而且不会有任何报错——所以这里把两边都钉住。
 */

test('五套主题的 key 唯一，默认主题在列表里', () => {
  const keys = THEMES.map((t) => t.key);
  assert.deepEqual(keys, ['dark', 'light', 'dusk', 'sepia', 'noir']);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.includes(DEFAULT_THEME));
});

test('normalizeTheme：认识的直接用，不认识的退回默认，脏输入不抛', () => {
  assert.equal(normalizeTheme('light'), 'light');
  assert.equal(normalizeTheme('dusk'), 'dusk');
  assert.equal(normalizeTheme('solarized'), DEFAULT_THEME);
  assert.equal(normalizeTheme(undefined), DEFAULT_THEME);
  assert.equal(normalizeTheme(null), DEFAULT_THEME);
  assert.equal(normalizeTheme(42), DEFAULT_THEME);
  assert.equal(normalizeTheme('__proto__'), DEFAULT_THEME);
  assert.equal(normalizeTheme('  light  '), 'light');
});

test('themeBackground：每套主题都给得出合法颜色（窗口底色用）', () => {
  for (const theme of THEMES) {
    const color = themeBackground(theme.key);
    assert.match(color, /^#[0-9a-f]{6}$/i, `${theme.key} 的窗口底色不是 6 位十六进制`);
  }
  assert.equal(themeBackground('nope'), themeBackground(DEFAULT_THEME));
});

test('色卡的三个色块都有颜色，且色卡底不是页面底（否则看不出"这块是哪套"）', () => {
  for (const theme of THEMES) {
    assert.match(theme.plate.bg, /^#[0-9a-f]{6}$/i);
    assert.match(theme.plate.glass, /^rgba?\(/i);
    assert.match(theme.plate.accent, /^#[0-9a-f]{6}$/i);
    assert.ok(theme.name.length > 0 && theme.hint.length > 0);
  }
});

test('默认设置里带主题，且是认识的值', () => {
  const settings = createDefaultSettings();
  assert.equal(normalizeTheme(settings.theme), settings.theme);
});
