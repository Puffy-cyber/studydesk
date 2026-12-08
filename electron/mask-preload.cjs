/**
 * mask-preload.cjs —— 遮罩窗口的桥
 *
 * 遮罩只需要两个能力：读一次"叫我起来干什么"，回一个动作。
 * 不能复用主窗口的 preload —— 那会把计时器、设置、数据全部暴露给这层全屏页面。
 */
const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = Object.freeze({
  MASK_READY: 'mask:ready',
  MASK_RESPOND: 'mask:respond',
});

contextBridge.exposeInMainWorld('studyMask', {
  /** 取本次提醒的内容（语录、错过几次、稍后时长） */
  ready: () => ipcRenderer.invoke(CHANNELS.MASK_READY),

  /** 回一个动作：'study' | 'snooze' | 'dismiss' */
  respond: (action) => ipcRenderer.invoke(CHANNELS.MASK_RESPOND, String(action)),
});
