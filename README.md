# dsh-cua-assist

CUA / See-Now 辅助插件（合并版）。由 `dsh-cua-fastpath` + `dsh-cua-metrics` 合并而来，
一个 bundle、一个插件行（`cua-assist`），依赖 `commands`、`tools` 两个服务。

## 操作协议（⚠️ 仅描述，未强制执行）

> ⚠️ **仅描述（description-only）**：本插件**没有**实现下面的等待/重试/放弃阈值；
> 这些只是给 agent 的行为描述，不是插件行为。
>
> **2026-12-18 实测**（DSH 0.3.0-rc.4，按 `tool/ptc-dispatch-start` → `tool/ptc-dispatch` 计时）：
>
> | 操作 | 样本数 | 最小 | 中位 | 最大 |
> |---|---|---|---|---|
> | `click`（鼠标动作） | 3 | 1442 ms | 3199 ms | 4910 ms |
> | `typeText`（键盘动作） | 3 | 194 ms | 544 ms | 550 ms |
> | `pressKey`（键盘动作） | 3 | 187 ms | 219 ms | 293 ms |
> | `getState`（读屏：无障碍树） | 7 | 2041 ms | 39778 ms | 56729 ms |
> | `getState`（出错） | 2 | 60946 ms | — | 62018 ms |
> | `getApp` | 7 | 98 ms | 1581 ms | 50860 ms |
> | `listWindows` | 8 | 60 ms | 70 ms | 2110 ms |
> | `listApps` | 13 | 52 ms | 529 ms | 5631 ms |
> | `getCapabilities`（查询，非操作） | 16 | 8 ms | 27 ms | 1355 ms |
> | `screenshot`（2 次均报错，无成功样本） | 2 | 145 ms | — | 2696 ms |
>
> **等待上限（描述值，按实测）**：鼠标 / 键盘 **3–5s**；读屏（`getState`）**60s**。
> 初版 3–6ms、10–21ms 均无法满足（实测 0.19–57s）→ 已按实测改为上面的秒级数值；仍仅为描述，不作为插件行为。

1. **优先内置自动命令**：agent 做操作时，第一步永远用内置 `cua_run_code` 里的 `cua.*` 命令（`listApps` / `findApps` / `getApp` / `getWindow` 的 `click`、`typeText`、`pressKey`、`scroll`、`getAccessibilityTree`、`setValue` 等）。**`/cua` 是人工命令，不属于 agent 自动化步骤**，不要用它来“开个头”或做验证前置。
2. **只有内置命令确实失败，才退到 UI 模拟**（手动鼠标/键盘）；UI 模拟一次只做一个动作。
3. **单次操作** = 一次鼠标动作、一次键盘动作或一次看屏幕（截图/读取屏幕）；一次只做一个。
4. **等待上限**：鼠标 / 键盘操作 **3–5s**（默认 5s）；读屏（`getState`）**60s**。发出单次操作后，最多等这么久拿它的回执（`dispatched`/返回值）。
5. **无响应 → 重试同一操作一次**（同样按对应时限）。
6. **仍无响应 → 放弃该单次操作**：报告“未响应”，继续下一个独立步骤；不无限重试、不重复派发同一操作。
7. 看屏幕（`see_now`）同样适用（其耗时未单独实测）；超时重试一次后再放弃该次看屏。

### 验证（验收） vs 插件调用（人工）

| | 验证（验收测试） | 插件调用（/cua） |
| --- | --- | --- |
| 谁发起 | agent | **人**在输入框敲 `/cua` |
| 用什么 | 内置 `cua_run_code` 的 `cua.*` 命令 + `cua_metrics` + `see_now` | 本插件的 `/cua` 快路径 |
| 能否用 `cua_run_code` 打字触发 `/cua` | **不可以**：会与该次 `cua_run_code` 的持久 PTC 状态并发，报 `persistent PTC does not accept concurrent runs for one state owner` | — |
| 结论归属 | 验证“内置 CUA / see-now / 计时”是否正常 | 单独人工验证 `/cua` 自身的可用性 |

> `/cua` 内部会再调 `cua_run_code`。所以它只能在**没有 cua_run_code 正在运行**时由人输入；用 `cua_run_code` 模拟键鼠去敲 `/cua` 会自我并发冲突（这不是任务或模型的问题）。

描述性常量（`index.js` 导出）：`OP_WAIT_MS = 5000`、`OP_WAIT_MIN_MS = 3000`、`OP_WAIT_MAX_MS = 5000`、`OP_SCREEN_READ_WAIT_MS = 60000`、`OP_RETRIES = 1`；`operationPolicy` 还标注 `agentAutomation: 'builtin-cua-commands-first'`、`humanCommand: '/cua'`、`enforcement: 'description-only'`。

## 一、`/cua` 本地快路径（**人工命令**）

在输入框由**人**直接输入 `/cua …`，不调用模型、不截图，经 `cua_run_code` 执行确定性操作（agent 自动化请直接用内置 `cua_run_code`）：

```
/cua help
/cua open <app>               启动 / 激活应用
/cua windows <app>            列出窗口
/cua scroll <app> up|down [N] 滚动（N 1..10，默认 3）
/cua type <app> <text>        在当前窗口输入文本
/cua key <app> <combo>        按键，如 ctrl+c
```

- `app` 用 `cua.listApps()` 的 displayName 或 id 匹配，可用双引号：`/cua scroll "Visual Studio Code" down 3`；
- 坐标用相对千分比（`relative: true`），不需要截图。

## 二、CUA / See-Now 耗时统计

只监听事件、内存统计（按会话），重启 DSH 后清空；不写文件、不改模型上下文。

- `cua/operation-submit` → `cua/operation-prepare`：提交 → 即将执行
- `cua/operation-submit` → `event.finished`：提交 → 完成
- `tools/execute` 包住 `cua_run_code` / `see_now` / `cua` 的工具调用总耗时

暴露：

- 模型工具 **`cua_metrics`**（参数 `all` / `reset`）— 返回统计对象
- 人类命令 **`/cua-metrics`** — 返回文本摘要（本会话）

## 安装 / 卸载

- 安装：`plugin_manager` → `install_bundle`，target 为该目录绝对路径；
- 本插件替换原来的两个插件后，应确保 profile 里不再有 `dsh-cua-fastpath`、`dsh-cua-metrics`（否则命令/工具会重复注册）。
