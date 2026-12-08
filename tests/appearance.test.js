import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MATERIALS,
  DEFAULT_APPEARANCE,
  MAX_WALLPAPER_CHARS,
  sanitizeAppearance,
  appearanceCssVars,
  appearanceBackground,
  materialOf,
  hexToRgb,
} from '../src/data/appearance.js';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

test('材质预设齐全且 key 唯一', () => {
  assert.ok(MATERIALS.length >= 4);
  assert.equal(new Set(MATERIALS.map((m) => m.key)).size, MATERIALS.length);
  for (const m of MATERIALS) {
    assert.ok(m.name && m.hint, `${m.key} 缺名字或说明`);
    assert.ok(Number.isFinite(m.blur) && m.blur >= 0);
  }
  assert.equal(materialOf('nope').key, MATERIALS[0].key);
});

test('空输入 / 脏输入都退回安全默认值', () => {
  assert.deepEqual(sanitizeAppearance(null), { ...DEFAULT_APPEARANCE });
  const dirty = sanitizeAppearance({
    accent: 'javascript:alert(1)',
    bg: '#GGG',
    material: '__proto__',
    glass: 9999,
    wallpaper: '<script>',
    wallpaperDim: -10,
    wallpaperBlur: 999,
    evil: 'ignored',
  });
  assert.equal(dirty.accent, null);
  assert.equal(dirty.bg, null);
  assert.equal(dirty.material, MATERIALS[0].key);
  assert.equal(dirty.glass, 200);
  assert.equal(dirty.wallpaper, null);
  assert.equal(dirty.wallpaperDim, 0);
  assert.equal(dirty.wallpaperBlur, 24);
  assert.ok(!('evil' in dirty));
});

test('三位色缩写会展开成六位，rgb 三元组正确', () => {
  const a = sanitizeAppearance({ accent: '#F0A', bg: '123456' });
  assert.equal(a.accent, '#ff00aa');
  assert.equal(a.bg, '#123456');
  assert.deepEqual(hexToRgb('#f0a'), { r: 255, g: 0, b: 170 });
  const vars = appearanceCssVars(a);
  assert.equal(vars['--warm'], '#ff00aa');
  assert.equal(vars['--warm-rgb'], '255, 0, 170');
  assert.equal(vars['--bg-rgb'], '18, 52, 86');
  assert.equal(vars['--on-warm'], '#fff8ee', '亮洋红上应该用浅色字');
});

test('强调色派生出 soft / deep / lit / data-strong，且能整体撤销', () => {
  const withAccent = appearanceCssVars({ accent: '#3aa0ff' });
  assert.equal(withAccent['--lit'], '#3aa0ff');
  assert.equal(withAccent['--data-strong'], '#3aa0ff');
  assert.match(withAccent['--warm-soft'], /^#[0-9a-f]{6}$/);
  assert.match(withAccent['--warm-deep'], /^#[0-9a-f]{6}$/);

  const without = appearanceCssVars({ accent: null });
  for (const key of ['--warm', '--lit', '--data-strong', '--accent', '--on-warm']) {
    assert.ok(!(key in without), `${key} 应该在关掉强调色后不再覆盖主题`);
  }
});

test('背景图只认 data:image，超长或伪装一律丢弃', () => {
  assert.equal(sanitizeAppearance({ wallpaper: PNG }).wallpaper, PNG);
  assert.equal(sanitizeAppearance({ wallpaper: 'file:///C:/a.png' }).wallpaper, null);
  assert.equal(sanitizeAppearance({ wallpaper: 'data:text/html;base64,PHNjcmlwdD4=' }).wallpaper, null);
  assert.equal(sanitizeAppearance({ wallpaper: `data:image/png;base64,${'A'.repeat(MAX_WALLPAPER_CHARS)}` }).wallpaper, null);
});

test('背景图开关与压暗 / 柔化变量', () => {
  const off = appearanceCssVars({ wallpaper: null, wallpaperDim: 0, wallpaperBlur: 0 });
  assert.equal(off['--wallpaper-on'], '0');
  assert.ok(!('--wallpaper-image' in off));
  assert.equal(off['--wallpaper-dim'], '0.00');
  assert.equal(off['--wallpaper-blur'], '0px');

  const on = appearanceCssVars({ wallpaper: PNG, wallpaperDim: 45, wallpaperBlur: 12 });
  assert.equal(on['--wallpaper-on'], '1');
  assert.equal(on['--wallpaper-image'], `url("${PNG}")`);
  assert.equal(on['--wallpaper-dim'], '0.45');
  assert.equal(on['--wallpaper-blur'], '12px');
});

test('玻璃浓度是主题默认值的倍数，实色材质不取景', () => {
  assert.equal(appearanceCssVars({ glass: 100 })['--glass-multiplier'], '1');
  assert.equal(appearanceCssVars({ glass: 0 })['--glass-multiplier'], '0');
  assert.equal(appearanceCssVars({ glass: 200 })['--glass-multiplier'], '2');
  assert.equal(appearanceCssVars({ material: 'solid' })['--glass-blur'], 'none');
  assert.match(appearanceCssVars({ material: 'frosted' })['--glass-blur'], /blur\(36px\)/);
});

test('窗口底色：自定义背景色优先，否则沿用主题底色', () => {
  assert.equal(appearanceBackground({ bg: '#123456' }, '#08080b'), '#123456');
  assert.equal(appearanceBackground({ bg: null }, '#f2efe8'), '#f2efe8');
  assert.equal(appearanceBackground({ bg: 'not-a-color' }, '#08080b'), '#08080b');
  // 'bad' 本身是合法的三位十六进制色，缩写会被展开
  assert.equal(hexToRgb('#bad').r, 187);
});
