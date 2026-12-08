/**
 * theme-boot.js —— 在样式表生效前把主题钉在 <html> 上
 *
 * 为什么需要一个单独的普通脚本（不是模块）：
 *   模块脚本是延迟执行的，等它跑起来页面已经画过一帧了，浅色主题会先闪一下深色。
 *   这个文件放在 <head> 最前面、同步执行，只做一件事：设一个属性。
 *
 * 主题从哪来：preload 把主进程传下来的 --studydesk-theme 挂在 window.studyDesk.bootTheme。
 * 取不到就退回默认值——首屏颜色不对是小事，脚本报错让整页白屏才是大事。
 */
(function () {
  var KNOWN = ['dark', 'light', 'dusk', 'sepia', 'noir'];
  var theme = 'dark';

  try {
    var bridge = window.studyDesk;
    if (bridge && typeof bridge.bootTheme === 'string' && KNOWN.indexOf(bridge.bootTheme) !== -1) {
      theme = bridge.bootTheme;
    }
  } catch (err) {
    /* 预加载还没就绪：用默认主题，不抛 */
  }

  document.documentElement.setAttribute('data-theme', theme);

  // --theme=light 这类临时覆盖要标出来：设置页读到 settings.theme 时不能把它改回去，
  // 否则"临时看浅色"这个能力在自己的设置页上就失效了。
  try {
    if (window.studyDesk && window.studyDesk.bootThemeFixed === true) {
      document.documentElement.setAttribute('data-theme-fixed', '1');
    }
  } catch (err) {
    /* 同上，不影响首屏 */
  }

  // 外观（强调色 / 背景色 / 玻璃质感）同样要在首帧之前定好，否则会先闪一下
  // 主题原色。主进程算好「变量 → 值」，这里只需同步写进 <html> 的 CSSOM；
  // 背景图是 base64，不进 argv，等启动后由 ui/appearance.js 补上。
  try {
    var packed = window.studyDesk && window.studyDesk.bootAppearance;
    if (typeof packed === 'string' && packed.length) {
      var vars = JSON.parse(atob(packed));
      if (vars && typeof vars === 'object') {
        for (var name in vars) {
          if (Object.prototype.hasOwnProperty.call(vars, name)) {
            document.documentElement.style.setProperty(name, String(vars[name]));
          }
        }
      }
    }
  } catch (err) {
    /* 外观读不出来最多是默认皮肤，不能让整页白屏 */
  }
})();
