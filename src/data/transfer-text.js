/**
 * transfer-text.js —— 导出/导入的错误码与中文说明
 *
 * 单独放一个文件是因为两个进程都要用：
 *   主进程 electron/transfer.js 用它做默认文案，渲染进程直接拿它显示。
 * 而 transfer.js 本身 import 了 node:crypto，渲染进程加载不了，
 * 所以文案不能写在那里。
 */
export const MIN_PASSWORD_LEN = 8;
export const MAX_PASSWORD_LEN = 200;

export const TRANSFER_ERROR_TEXT = Object.freeze({
  'bad-password': '密码不对，或者文件已经损坏',
  'weak-password': `密码至少 ${MIN_PASSWORD_LEN} 位`,
  'not-archive': '这不是 StudyDesk 导出文件（.studydesk）',
  'unsupported-version': '这个文件由更新版本的 StudyDesk 导出，请先升级',
  'corrupt-archive': '文件已损坏，读不出来',
  'too-large': '文件超过 50MB',
  'too-many-records': '文件里的记录数量异常，已中止',
  'invalid-data': '导入的数据没通过校验，原有数据未改动',
  'timer-running': '正在计时，先结束这一段再导入',
  cancelled: '已取消',
});

export function describeTransferError(code) {
  return TRANSFER_ERROR_TEXT[code] || '操作失败，详见诊断信息';
}
