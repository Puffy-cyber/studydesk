# StudyDesk

本地优先的个人学习工作台。单机运行、无需登录、数据存在自己机器上。

坐着计时（可挂到任务和子步骤上）· 三层任务（清单 → 任务 → 子步骤）· 热力图与周月统计 ·
学习提醒与全屏遮罩 · 加密导出与合并导入 · 五套主题 + 自定义外观 · 免安装便携版。

---

# 第一部分 · 使用

## 下载与安装

到 **Releases** 页面下载：https://github.com/Puffy-cyber/studydesk/releases

`StudyDesk-<版本>-win-x64.zip` → 解压到任意文件夹 → 双击 `StudyDesk.exe`。
不用安装、不用登录、不用 Node。第一次运行会在 exe 旁边生成 `data/`，学习记录就在里面。

- 这是**便携版**而不是安装包：没有开始菜单项、不写注册表、没有卸载程序，删掉整个文件夹就是卸载。
- 包没做代码签名，首次打开可能被 SmartScreen 拦一下，点「更多信息」→「仍要运行」即可。
- 只在 Windows x64 上实测过；mac / Linux 目前只能从源码跑（见「从源码运行」）。
- 整个文件夹拷进 U 盘就能带着走，学习记录跟着文件夹走。

## 界面总览

左侧一列图标导航：**计时 · 任务 · 统计 · 历史 · 设置**。关窗不是退出——收进托盘，提醒继续；
真正退出走「应用 → 退出 StudyDesk」（Ctrl+Q）。这么设计是因为"点个 × 提醒就永久消失，
而用户以为程序还在跑"是这类应用最典型的事故。

## 计时

1. 计时页点 **开始**，环形进度开始走。
2. 想让这段时间记在某个任务名下：先在「任务」页建好任务，再到计时页的任务下拉里选它，
   还可以细选到某个子步骤。选了任务，这段时间就会计入该任务的「已投入」。
3. **暂停**会立刻闭合当前时间段（segment）——暂停的时间不计入，跨零点的段自动拆成两天。
4. 今天学了多久、连续打卡几天，页面上直接能看到。

## 提醒与遮罩

1. 在「设置 → 提醒」里配置学习窗口：周几、几点到几点、间隔多少分钟。
2. 到点会弹**全屏遮罩**：大时钟 + 一句标语 + 「开始学习 / 稍后 5 分钟」；按 Esc 可先关掉（下一次提醒照常）。
3. 正在计时、刚暂停不久、遮罩已开着……这些时候不会打扰（见技术部分的抑制规则）。
4. 程序没运行就不会提醒——这是本地应用的物理限制。想让它常驻：托盘菜单里有**开机自启**（打包版可用）。

## 任务

- 左侧是**清单**，右侧是清单里的**任务**。添加任务填：标题、预估分钟、截止日期、优先级、重复。
- 每条任务可以展开**子步骤**，子步骤行尾有 ▶ 可以**单独计时**，时长自动归到该任务。
- 顶部筛选五档：全部 / 今天 / 本周 / 逾期 / **今天 · 全清单**（跨清单把今天到期和逾期的任务一次列出）。
- 重复任务点「完成」会自动生成下一条：每天 / 工作日 / 每周 / 每月（短月回落月末）/ 隔 N 天。
- 到期的任务当天弹一次系统通知；逾期没做完，第二天再提一次。首次会由 Windows 询问是否允许通知。
- 任务全部完成且 30 天没动的清单会**自动归档**（不删数据，随时恢复）。任务可拖拽排序。

## 统计与历史

- 统计页：累计学习、平均每日、连续打卡（当天 ≥ 打卡线，默认 30 分钟）、本周合计四张卡，
  外加热力图（颜色深浅 = 当天时长四档）、按星期平均、最近排行。所有数字都从学习记录实时算出，
  把光标移到图形上会显示当天明细。
- 历史页：按天分组的时间段列表。可以**改时间**（支持跨零点的段）、**删记录**——删是软删，
  4 秒内可撤销；删掉的记录依然会从统计里消失。

## 数据备份与搬家

- 学习记录就是 exe 旁边 `data/` 里的一个 JSON 文件（记事本可打开），**备份 = 拷贝这个文件夹**。
- 程序自己也在护着它：每次保存前先把上一份好数据留成回滚副本，另留最近 20 份自动快照。
- 换设备用「设置 → 导出」生成**加密文件**（`.studydesk`，AES-256-GCM，密码即钥匙，丢了无法找回），
  在新机器上「导入」选**合并**——两边记录按 id 比对、新者胜，一条不多一条不少。

## 外观

- 「设置 → 外观」：五套主题（夜珀 / 日光 / 暮蓝 / 旧纸 / 墨黑）点色卡即换，无闪烁重启。
- 主题之上还有四个个人化旋钮：**强调色**、**背景色**、**背景图**（自动压到 1600px / JPEG），
  以及上层卡片的**浓度**与**质感**（液态玻璃 / 磨砂 / 通透 / 实色）——调低浓度，下方的颜色或壁纸会从卡片里透出来。

## 已知限制

- 程序没运行就不会提醒（关机、退出、崩溃都不会）。
- 关窗是收进托盘；退出走托盘菜单或 Ctrl+Q。
- 任务排序只支持同清单内拖拽（跨清单请用编辑改归属）。
- 导出文件只认 `.studydesk`；导出时正在进行的那一段不算（它还没闭合）。
- 统计页一次拉全量记录在前端算：一天 40 段 × 10 年 ≈ 14 万条还没问题，再多要考虑分页。
- 遮罩铺在鼠标所在的那块屏上（多显示器只遮一块）。
- 别拿 4K 原图当背景：背景图存在数据文件里，最大 3MB。
- 「面板浓度」调到 0 时深色主题下卡片几乎只剩描边，需要自己配一张不太花的图（或调高压暗）。
- 通知权限被 Windows 拒绝后不会再打扰，也不会重问。

---

# 第二部分 · 技术

以下按「由浅入深」排列：先看得到摸得着的（目录、数据文件），再进入各模块的规矩，
最后是加密、打包这些深水区。改代码前至少读完「数据层约束」。

## 从源码运行

```bash
npm install      # 首次需要
npm start        # 启动应用
npm run smoke    # 无窗口自检：安全基线 + 数据层 + 计时器来回一趟，然后退出（CI 用）
npm test         # 174 条断言（数据层 / 存储 / 记录增删改 / 计时 / 调度 / 任务 / 导出加密 / 主题 / 外观 / 滚轮 / 到期提醒 / 设置 / 安全，不需要 Electron）
npm run dist     # 打出免安装目录 + zip（release/），解压双击即用
```

需要 Node.js 22 LTS 或更高。

> `npm start` 走 `scripts/start.mjs`，它会先删掉环境里的 `ELECTRON_RUN_AS_NODE` 再拉起
> 真正的可执行文件。这个变量会让 `electron.exe` 退化成纯 Node，报
> `does not provide an export named 'app'`——基于 Electron 的 IDE（WorkBuddy、VS Code）
> 内置终端里通常都带着它。有了启动器，bash / PowerShell / cmd 三种终端行为一致。

开发用参数：

```bash
node scripts/start.mjs --shot=out.png             # 走真实数据目录，截图后退出
node scripts/start.mjs --shot=m.png --shot-page=stats --shot-scroll=520   # 切页 + 下滚再截
node scripts/start.mjs --shot=m.png --shot-page=mask                      # 真弹一次遮罩再截
node scripts/start.mjs --data-dir=/tmp/demo       # 用另一份数据目录（做演示/截图，不碰真实数据）
node scripts/start.mjs --hidden                   # 不弹窗，直接进托盘（开机自启用）
node scripts/start.mjs --theme=light              # 只在这次运行里换主题（不落盘，截图用）
node scripts/start.mjs --shot=m.png --shot-click=".task-item .link-btn"   # 点开子步骤再截
node scripts/start.mjs --devtools                 # 顺带打开 DevTools
```

截图时窗口必须可见：隐藏窗口不重绘，`capturePage` 会拿到旧帧。
滚动容器是 `.main`（`body` 是 `overflow:hidden`），`window.scrollTo` 不起作用。

## 目录一览

```
electron/
  main.js           主进程：窗口、单实例锁、便携模式、数据层/计时/提醒/托盘的组装
  security.js       安全基线：CSP、权限默认拒绝、外链白名单、按页面身份授权 IPC
  ipc.js            IPC 通道定义与注册（主窗口 / 遮罩窗口两组，互相隔离）
  storage.js        数据持久化：原子写、备份轮转、启动校验、版本迁移
  segments.js       学习记录的增删改查（软删除留墓碑、入参白名单重建）
  timer.js          计时器状态机：暂停即闭合段、心跳、崩溃恢复
  scheduler.js      提醒调度：槽位计算、抑制规则、错过计数（决策部分是纯函数）
  settings.js       设置清洗与保存（白名单重建 + 范围钳制 + 文档校验）
  tasks.js          任务：清单/任务/子步骤、重复生成、排序、自动归档
  due-reminders.js  任务到期提醒的判定（纯函数：谁该提醒、今天提醒过谁）
  transfer.js       数据出门：加密导出 / 合并导入（AES-256-GCM + scrypt）
  mask-window.js    全屏遮罩窗口管理
  tray.js           托盘图标与开机自启
  preload.cjs       主窗口的桥（沙箱下必须是 CJS，主题在启动参数里一起带下去）
  mask-preload.cjs  遮罩窗口的桥（只暴露两个方法）
src/
  index.html        主页面（计时 / 任务 / 统计 / 历史 / 设置）
  mask.html         全屏遮罩页
  app.js            启动与路由（页面逻辑都在 pages/ 下）
  theme-boot.js     首帧之前把 data-theme / 外观变量写到 <html> 上（普通脚本，模块会晚一帧）
  ui/               dom.js（元素构造）/ format.js（时间格式化）/ icons.js（图形导航）
                    tooltip.js（唯一的悬停出口）/ appearance.js（外观变量）/
                    wheel-guard.js（滚轮调速）
  pages/            timer.js / tasks.js / stats.js / history.js / settings.js / diagnostics.js
  mask.js           遮罩渲染入口
  styles/           base.css（结构）/ lens.css（交互层）/ themes.css（五套主题令牌）/ mask.css（遮罩）
  data/             纯函数数据层（day.js / aggregate.js / themes.js / appearance.js / wheel.js / transfer-text.js）
assets/
  icon.svg/.png/.ico  应用图标（脚本生成，含 16–256 多尺寸 ICO）
  tray.png          托盘图标（脚本生成，32×32）
tests/              node --test
scripts/
  start.mjs         启动器：清掉 ELECTRON_RUN_AS_NODE 再拉起 Electron
  pack.mjs          打包：运行时 + 源码 + portable.flag → release/ 的目录与 zip（不联网）
  make-icon.mjs     图标生成器（零依赖写 PNG + 拼 ICO）
portable.flag       存在即启用便携模式（数据写到 ./data）
LICENSE / SECURITY.md / .github/workflows/ci.yml
```

## 数据文件：一个你能打开的 JSON

**为什么不用 localStorage**：它是 Chromium 的 LevelDB 碎片，拷不走、看不懂、修不了。
换成 `data.json` 之后，"整个文件夹搬走 = 数据和程序一起搬走"这件事才真的成立。

```
<数据目录>/
├── data.json                  主数据，2 空格缩进的 JSON，可直接用记事本打开改
├── data.bak.json              上一份确认写过的好数据
├── backups/
│   ├── snap-<时间戳>.json          自动快照，默认保留最近 20 份，至少间隔 10 分钟
│   ├── premigrate-v1-<时间戳>.json  版本升级前的原样备份，永不自动删
│   ├── pre-import-<时间戳>.json     覆盖导入前的自动备份
│   └── corrupt-<时间戳>-data.json   解析失败的坏文件，永不自动删（保留现场）
└── exports/                   导出的加密文件（.studydesk）
```

## 保存与恢复：坏文件绝不静默覆盖

保存四步，缺一步就会丢数据：

1. 校验文档（字段不合法直接拒绝写入，**绝不让坏数据落盘**）
2. 把上一份好数据写进 `data.bak.json`（顺带按节流写快照）
3. 新内容写入 `data.json.tmp` → `fsync`（不 fsync 的话断电后文件可能是空的）
4. `rename` 覆盖 `data.json` —— 同一分区上是原子操作，要么旧要么新，不存在半个文件

启动时的恢复顺序：

```
data.json 能用？ ──是──→ 直接用
      │否
      ├─→ data.bak.json 能用？ ──是──→ 恢复 + 修复主文件（坏文件隔离进 backups/）
      │否
      ├─→ backups/snap-*.json 有能用的？ ──是──→ 恢复
      │否
      └─→ 隔离坏文件 + 新建空文档，并在界面上明说"数据丢失"
```

版本迁移的顺序是**先迁移再校验**：v1 的老文件本身过不了 v2 的字段校验，
反过来的话用户升级一次就丢数据。数据文件版本比程序新时（降级打开），进入**只读模式**：
一个字节都不写，界面上明确提示，避免旧版本把新字段抹掉。

## 数据层约束（改代码前先读）

1. `segments` 是唯一事实来源。任何统计都是派生，**不准另外存"今天学了多久"**。
2. 判断"哪一天"一律用本地时区，**禁止 `toISOString()`**。东八区 08:00 前的记录用 UTC 会算到前一天。
3. `dateKey` 固定 `'YYYY-MM-DD'`，可以直接按字符串比大小。
4. 星期用 ISO：1 = 周一 … 7 = 周日。
5. 打卡 = 当天派生总时长 ≥ 30 分钟，一天一次；删记录会自动回退。
6. 重叠记录只报警（`findOverlaps`）不自动合并——静默合并会悄悄改用户数据。
7. 任务只通过 `segment.taskId` 和记录相连，**不参与任何统计**。删掉任务，记录照样在，
   只是历史里显示不出任务名——时长不能因为整理任务清单而消失。

## 计时器：暂停即闭合

1. **暂停即闭合一个 segment**。不存累加器，所以"暂停时间不计入""跨天拆分""崩溃恢复"三件事同时成立。
2. **时长永远由时间戳算**，UI 每秒是 `now - startedAt`，不是 `elapsed += 1000`。
   定时器会漂移、窗口被遮住会被节流，累加式误差能到分钟级。
3. **每 30 秒把 heartbeatTs 落盘**（跳过备份）。崩溃后按最后一次心跳补记：
   宁可少记 30 秒，也不虚记几个小时。恢复成"暂停"而不是"运行中"——
   不能让用户第二天打开就看到计时器还在跑。

不足 1 秒的段直接丢弃，但会在 `logs` 里留一条记录，不然用户会以为计时器坏了。

## 统计与历史的口径

统计页的每个数字都由 `segments` 派生，**没有任何"今日学了多久"的缓存字段**。
改一条记录 → 日总时长、打卡、streak、热力图、平均值、排行同时变。

| 指标 | 口径 |
| --- | --- |
| 累计学习 | 所有有效段的总和（软删的、跨天拆过的都按拆分后算） |
| 平均每日 | 分母 = 从最早记录日到今天的天数，**含 0 分钟的日子** |
| 连续打卡 | 当天累计 ≥ 打卡线（默认 30 分钟）；今日宽限开启时，今天还没达标不算断 |
| 本周合计 | 周一 → 周日（ISO 周），不是"最近 7 天" |
| 热力图 | 周数按卡片宽度自动算（13–53 周）；1–29 / 30–59 / 60–119 / ≥120 分钟四档 |
| 按星期平均 | 分母同样含 0 分钟的日子：某天没学也算进那个星期几的样本 |

历史页三条规则：跨天的段挂在开始那天但日总时长按本地午夜拆；编辑用 `datetime-local`
（两个 `time` 输入会把跨天段的日期悄悄改掉）；删除是软删（`deletedAt` 墓碑，为将来同步传播
删除做准备），4 秒内可撤销。

## 提醒调度

1. **槽位从窗口自己的 `start` 起算**，第一个槽 = `start + interval`。
   `07:00 开始、间隔 30` → 第一次是 07:30，不是 07:00。
2. **`lastFired` 按窗口 id 分开记**。共用一个时间戳，上午的提醒会把下午的槽吃掉。
3. **冷启动只登记不弹**。早上九点打开程序，不会被 7:40 那个早就过去的槽追着弹。
4. **错过多次只补最近一个**，其余计入 `reminders.missed` 与 `logs`。

抑制条件（任何一个成立就不弹，但槽位照样前移，避免关掉后又立刻补弹）：

| 条件 | 原因码 | 说明 |
| --- | --- | --- |
| 计时器运行中 | `timing` | 学习中不打扰 |
| 暂停不超过 10 分钟 | `paused-short` | 暂停久了说明人走了，该提醒 |
| 遮罩已显示 | `mask-open` | 不叠第二层 |
| 今天已暂停 | `paused-today` | 到次日 00:00 |
| 稍后未到期 | `snoozed` | 「稍后 N 分钟」走独立通道 |

抑制也会写日志（`reminder-suppressed`），否则事后看数据会以为提醒坏了。

## 任务模块

三级：清单 → 任务 → 子步骤（子步骤默认收起，点开才展开）。
字段：标题、备注、预估分钟、截止日期、优先级（高/中/低）、重复、order。

1. **实际耗时只由 `segment.taskId` / `segment.stepId` 派生**。任务页的「已投入」「子步骤时长」
   和统计页用的是同一份记录，不存在第二套账——所以删记录、改时长，任务那边立刻跟着变。
   子步骤可以单独计时（行尾的 ▶），但它不是独立实体：时长落在段的 `stepId` 上，
   步骤本身不存任何累计值。
2. **重复任务完成时生成下一条**，原任务保持完成状态。下一条的日期从原日期往后数到
   **晚于今天**：隔了五天再点完成，不会给你一条已经过期、或者今天又得交一次的任务。
   六种规则：不重复 / 每天 / 工作日 / 每周 / 每月（同一天，短月回落到月末）/
   隔 N 天（`repeatEvery`，2–30）。全部是"直接算落点"，不逐天试——
   一条 2023 年的每日任务拖到 2026 年完成，逐天试要循环一千多次。
3. **拖拽后整组重排 order**（1000、2000、3000…）。几十条的量，重排比"两数取中间"
   少一个"间隔耗尽"的分支，也少一类边界 bug。
4. **归档不删**。任务全部完成、且最后一条完成于 30 天前的清单，会在启动时自动归档；
   也可以手动归档/恢复。归档只是换个视角，数据一个字节都没动。
5. **正在计时的那一段不能中途换任务**。换任务从下一段生效——否则整段时长会被贴到
   错的标题下面，而用户不会发现。换任务时如果没指定步骤，`stepId` 会被一起清空，
   避免把时长记到上一条任务的步骤上。
6. **筛选是派生视图，不改数据**。全部 / 今天 / 本周（周一到周日整周）/ 逾期 四档，
   数字按当前清单算；「逾期」只算未完成的，完成的不该红着。
   第五档「今天 · 全清单」是**跨清单的反向视图**：不看当前选中哪个清单，把所有未归档清单里
   「今天到期 + 已逾期」的未完成任务一次列出来，每行补一个所属清单标签。

**到期提醒**（`electron/due-reminders.js`）与打卡提醒分开：打卡提醒是"该学了"，
到期提醒是"这件事今天到期"。同一个任务每个自然日只提醒一次（`reminders.dueFired` 记
`taskId → 日期`），逾期但没完成的任务在第二天会重新提醒一次——不是每小时骚扰一次。

新清单不填名字时叫「任务清单 #N · MM-DD」；用户改过名之后不再自动覆盖，这个只发生一次。

## 加密导出与合并导入

换设备、备份、手动同步，全靠这一个文件。格式：

```
[4B "SDSK"] [4B 头长度 N] [N 字节明文头 JSON] [密文体] [16B GCM tag]
明文头 = { format, version, cipher, kdf, kdfParams, salt, nonce, deviceId, createdAt }
密文体 = AES-256-GCM(派生密钥, nonce, JSON.stringify({ doc }))
```

1. **明文头里不放条数、不放摘要**。能在不解密的情况下看出"这人存了一万多条"，
   本身就是一种泄露。头只放解密必需的东西。
2. **明文头同时是 AAD**。改一个字节（比如把 KDF 强度降下来）整个文件就解不开，
   降级攻击在这里走不通。
3. **密码就是唯一的钥匙**：不落盘、不进日志、不进返回值，丢了没有任何找回办法。
   导出按钮按下后输入框立刻清空，界面上不留痕。
4. **合并是默认模式，也是安全的日常用法**：逐条按 `id` 比对，`updatedAt` 大者胜。
   同一份文件导两次，记录一条不多一条不少。墓碑（`deletedAt`）跟着传播，
   在另一台机器删掉的记录不会被旧文件复活。
5. **只有 segments / tasks / lists 参与合并**。settings / timer / reminders / logs
   是本机的运行时状态，把别的机器的"上次提醒在 12:00"搬过来只会让调度错乱。
6. **覆盖导入先自动备份**到 `backups/pre-import-<时间戳>.json`，并把计时器归零、
   提醒状态清空（窗口跟着文件换了，旧的 `lastFired` 对应的是旧窗口 id）。
   `deviceId` 永远保留本机的——它是这台机器的身份。

**KDF 用 scrypt，不是 Argon2id。** Node 没有内置 Argon2，要引带 C++ 编译产物的原生模块，
Windows 上装包常常要先装 VS Build Tools——这跟"下载解压即用"直接冲突。
scrypt 是 Node 内置（RFC 7914），这里用 N=2^17、r=8、p=1，内存成本约 128MB，
抗 GPU 能力同一量级。明文头里记了 `kdf` 字段，将来真要换，改这一格就行，老文件照样能读。

## 主题与外观引擎

五套主题：夜珀 `dark`（默认，暖黑 `#08080b`）/ 日光 `light`（暖纸白 `#f2efe8`）/
暮蓝 `dusk`（深海蓝 `#0a1020`）/ 旧纸 `sepia`（羊皮纸 `#ece0c9`）/ 墨黑 `noir`（纯黑）。

**规矩只有一条：组件里不许写死颜色。** 所有颜色都在 `src/styles/themes.css` 里定义成四类令牌：

1. 字面量 `--bg` / `--paper` / `--photon` / `--warm` / `--cool` / `--danger` …
2. 三元组 `--*-rgb`（给 `rgba()` 用，这样原来每一处的透明度都不用改就能跟着换主题）
3. 材质 `--glass-bg` / `--glass-shadow` / `--glass-rim` / `--border` / `--surface` / `--field-bg`
4. 亮态 `--lit`（计时环、进度条、运行指示灯）：深色主题里就是光子色，浅色主题里必须换成
   饱和琥珀——把近黑的墨色画成 3px 描边，看起来是一圈黑线，而不是"在发光"。
   同理，玻璃上的高光一律用 `--spec`（光源在左上，与主题深浅无关）；
   热力图/柱状图的"最强一档"用 `--data-strong`（浅色里是暖棕而不是白）。

**每一个 HTML 页面都必须引 themes.css。** 遮罩页曾经漏引，`base.css` 里 `--text: var(--paper)`
的整条链失效，文字回退成浏览器默认的黑，压在遮罩的深底上什么都看不见——这类问题的症状
就是"黑字黑底"，排查思路是查变量是不是无定义回退。

换主题 = 给 `<html>` 换一个 `data-theme`，没有任何一条布局规则参与。
**为什么启动不闪**：主题走 `webPreferences.additionalArguments` 进 preload 的 `argv`，
`src/theme-boot.js` 在 `<head>` 里同步读到就直接写到 `data-theme` 上。
用模块脚本或 IPC 都来不及——那要等页面画完第一帧，浅色主题会先闪一下深色。
窗口底色也一起设置，拉伸窗口时不会露出另一套主题的底色。
**改了主题之后**：写 `settings.theme`（落盘）→ 改窗口底色 → 广播 `theme:changed`，
三件事少一件就会出现"设置里是浅色、窗口边框还是黑的"。

遮罩窗口不跟随主题：它是"打断"，用不透明深色压住桌面是刻意的（透明窗口在 Windows 上坑多）。

主题之上的**外观旋钮**（`settings.appearance`）：

| 旋钮 | 取值 | 落到哪里 |
| --- | --- | --- |
| 强调色 `accent` | `#rrggbb` 或 null（跟随主题） | `--warm` / `--lit` / `--data-strong` / `--amber` 及其 `-rgb` 三元组 |
| 背景色 `bg` | `#rrggbb` 或 null | `--bg` / `--bg-rgb` + 窗口 `backgroundColor` |
| 背景图 `wallpaper` | data: URL 或 null | `--wallpaper-image` 铺在 `.wallpaper` 层 |
| 面板浓度 `glass` | 0–200（100 = 跟随主题） | `--glass-multiplier`，卡片背景 alpha 乘这个数 |
| 材质 `material` | liquid / frosted / crystal / solid | `--glass-blur` / `--glass-rim` / `--glass-sheen` |

`src/data/appearance.js` 是纯函数：`sanitizeAppearance`（白名单 + 钳范围）、
`appearanceCssVars`（→ 一串 CSS 变量）、`appearanceBackground`（→ 窗口底色）。
主进程、渲染进程、单测共用同一份，不会出现"设置里存得下、界面读不出来"。

**为什么背景图走 IPC**：选图、缩放、编码都在主进程用 `nativeImage` 做——超过 1600px 先等比缩，
再压成 JPEG 80，超 3MB 直接拒绝。落盘的是 data: URL（CSP 放行 `data:`，`file://` 反而会被挡）；
首帧不等 IPC，背景图在启动后由 `appearance.get()` 补上，所以第一次打开会先看到纯色底再出图——
不能让一张 1MB 的图卡住首屏。**浓度是真的"透"**：卡片背景 = 主题的卡片色 × 倍数，
不是给页面套一层遮罩；「实色」材质则把 `backdrop-filter` 关掉，彻底不取景。

## 交互细节

**滚轮守卫**：Chromium 里 `number / time / date / select` 在滚轮经过时会直接改值，
触控板一次轻扫能发几十个 wheel 事件——"设个时间"一滚就跳掉十几分钟。
`src/data/wheel.js` 把判断做成纯函数（`wheelDecision`），`src/ui/wheel-guard.js`
在 `document` 上以捕获阶段拦一道：未聚焦不动值（滚动交给页面）；已聚焦也要慢
（累计 |deltaY| ≥ 60 且距上次放行 ≥ 160ms 才放行一格）；文本框、Ctrl+滚轮（缩放）一律不碰。

**tooltip**：界面上凡是"不写就看不懂"的地方挂一个 `?` 标记（`data-tip`），
文字只在悬停 / 键盘聚焦时出现。删掉了所有 subtitle、hint、装饰性说明——
常驻解释文字没人读，悬停才需要的解释才不碍事。

**任务徽章**是带字的小胶囊（高 / 低 / 每天 / 隔 3 天 / 今天 / 逾期 4 天），
颜色只做语义强调——纯色块试过一轮，认不出来。

## 界面体系

视觉参考 [ruiqichenbiec/design-systems](https://ruiqichenbiec.github.io/design-systems/) 的 Lens 分支：
**玻璃承载信息，液体表达连续变化，光表达状态**。实现是原生 DOM/CSS，没有 WebGL、没有运行时依赖。

| 层 | 文件 | 规矩 |
| --- | --- | --- |
| 结构与组件 | `src/styles/base.css` | 布局与组件，颜色全部引用令牌 |
| 交互覆盖层 | `src/styles/lens.css` | 覆盖在 `base.css` 之后，重建尺度/运动曲线 + 材质与图形语言 |
| 主题令牌 | `src/styles/themes.css` | 五套主题的颜色与材质，最后加载，优先级最高 |
| 外观变量 | `src/ui/appearance.js` | 把 `settings.appearance` 变成 CSS 变量，并订阅变更 |
| 提示 | `src/ui/tooltip.js` | 唯一的悬停解释出口，读取 `data-tip` |
| 图标 | `src/ui/icons.js` | `createElementNS` 生成，不拼 HTML 字符串 |

玻璃 = 低alpha纸色 + `blur(20px) saturate(1.35)` + 上/左 1px 内侧高光 + 深软阴影，
**中心通透、没有一圈粗亮边**。圆角 22 / 14 / 60 / 999，弹簧 `cubic-bezier(.2,.9,.25,1.22)`。

**没有跟随光标的放大镜。** 早先版本会在图表区克隆一块 2.4× 的放大镜并跟随光标，
代价是：满屏一个晃动的圆窗、每帧搬一次 DOM、浅色主题下边缘高光变成黑圈。
现在悬停明细直接写在元素的 `data-tip` 上，交给统一的 tooltip——
同样的信息，零帧率成本，也不用为它解释"这个圆是什么"。
导航选中态是一块**滑动的玻璃透镜**，不是背景色块。

## 安全基线

启动后「诊断」页会自己列检查项，五项都要是绿的：

| 检查项 | 期望 |
| --- | --- |
| nodeIntegration 已关闭 | `window.require` 为 `undefined` |
| sandbox 已开启 | `window.process` 为 `undefined` |
| preload 桥可用 | `window.studyDesk.ping` 是函数 |
| IPC 往返正常 | `app:ping` 有返回 |
| 运行时信息 | 能读到版本号与数据目录 |

`npm test` 里另有静态检查，盯着这些配置不许被改回去（包括"preload 通道名与 ipc.js
不一致"这种隐蔽问题）。

## 图标

`scripts/make-icon.mjs` 是零依赖的图标生成器：直接写 PNG（zlib + CRC，不引 canvas/sharp），
再拼一个多尺寸 Windows ICO（16/24/32/48/64/128/256）。图形和界面是同一套语言——
琥珀色计时环 + 一枚亮光点 + 中间摊开的书。

```bash
npm run icons        # 重新生成 assets/icon.svg / icon.png / icon.ico / tray.png
```

窗口图标用 `icon.ico`（Windows 会按 DPI 选尺寸），托盘用 32px 的 `tray.png`。
改图形就改脚本里的几何常量，不要手改 PNG。

## 打包与发布

```bash
npm run dist        # 出目录 + zip：release/StudyDesk-<版本>-<平台>-<架构>/ 和同名 .zip
npm run build       # 只出目录，不压缩（调试最快）
```

产物是 **zip**，不是安装包：解压后双击 `StudyDesk.exe` 就能用，和便携模式配合得最好。

**用自己写的 `scripts/pack.mjs`，不用 electron-builder。** 原因很实在：electron-builder 把真正
干活的二进制（`app-builder-bin`、`winCodeSign`、`nsis`…）放在**运行时**才下载，离线或者连不上
GitHub 的机器上会卡在 `packaging` 整整十分钟，最后只抛一行
`⨯ Timeout awaiting 'request' for 600000ms`——既没有 `release/` 目录，也不告诉你缺的是哪个
二进制（本项目实测两次都是这样，exit 1）。而我们要的东西很朴素：一份 Electron 运行时 +
我们的源码 + 一个 `portable.flag`，压成一个 zip。`pack.mjs` 就干这三件事，不联网，30 秒出包。

**改名换不掉 exe 里的资源**。`electron.exe` → `StudyDesk.exe` 只是文件名，资源管理器读的是
PE 资源段：图标还是 Electron 的、属性里写着 "Electron"。所以 `pack.mjs` 在改名之后用
`resedit`（纯 JS，devDependency，只在这一步用）把 `assets/icon.ico` 的 7 个尺寸塞进图标组，
并写回 `FileVersion` / `ProductName StudyDesk` / `FileDescription`。这一步失败不会让打包失败——
程序照样能跑，只是图标丑，日志里会留一行原因。代价是 Electron 自带的代码签名失效
（所以我们才不签名；将来要签，顺序必须是"先嵌资源、后签名"）。

**故意不用 electron-builder 的 `portable` target**——它会把程序解到临时目录再运行，
数据目录就跟着跑到临时目录里，用户清一次缓存，学习记录就没了。便携由我们自己的
`portable.flag` + `app.setPath('userData')` 实现：

```
StudyDesk-0.1.0-win-x64/
  StudyDesk.exe          ← 由 electron.exe 改名
  portable.flag          ← 有它才把数据写到同级 data/，没有就用系统标准目录
  resources/app/…        ← electron/ src/ assets/ package.json
  data/                  ← 首次运行后出现：data.json / backups / exports / .runtime
```

`.runtime/` 是刻意折起来的：Chromium 默认把 Cache、GPUCache、Local Storage 等十几个目录
摊在 userData 根目录，会把"一个文件夹装下所有数据"变成一堆看不懂的东西。
目录不可写时（Program Files、只读盘）会自动回退到系统标准目录，不会崩。

打包时**不带 node_modules**：运行时零依赖。源码以明文放在 `resources/app/`（不做 asar）——
这个应用的体积全在 Chromium 上，asar 省不了多少，却会让「出问题时能直接看文件」变成「先解包」。

**发版是自动的**：给提交打 `v*` tag 并推送，CI 跑测试 + 冒烟 + 打包，然后把 zip 挂到 Release：

```bash
git tag v0.1.1 && git push origin v0.1.1
```

CI（`.github/workflows/ci.yml`）在 Windows + Ubuntu 上跑测试，Windows 上再跑一次冒烟自检。
`release/` 不入库。别把 Actions 页面里的 `StudyDesk-portable` 当下载入口——那是 CI 中间产物，
**要登录 GitHub 才能下载**（匿名请求 401），而且默认 90 天后过期。Release 附件才是长期地址。

## 设计文档

《StudyDesk 开发定稿 v3》——数据模型、各模块规则、安全设计、M0–M10 路线。

## 许可证

MIT
