# Inbound 消息拦截

在消息进入 Agent 之前，用自定义脚本拦截并直接回复。

## 0. 从零开始（可选）

若尚未搭建 OpenClaw 环境，可按以下步骤编译并运行：

```bash
# 克隆仓库
git clone https://github.com/openclaw/openclaw.git && cd openclaw

# 安装依赖
pnpm install

# 编译
pnpm build
pnpm ui:build

# 运行 gateway（开发模式可直接用 pnpm openclaw，无需 build）
pnpm openclaw gateway run
```

## 1. 写脚本

脚本从 stdin 读 JSON，向 stdout 写 JSON。示例见 `intercept-test.js`。

### 输入（子进程 stdin 收到的 JSON）

```json
{
  "message": {
    "sessionKey": "agent:main:telegram:chat-1",
    "provider": "telegram",
    "surface": "...",
    "from": "用户ID",
    "to": "bot ID",
    "body": "用户原始消息",
    "bodyForAgent": "给 Agent 的正文",
    "commandBody": "命令解析用正文",
    "messageId": "消息ID",
    "timestamp": 1234567890,
    "chatType": "private|group",
    "accountId": "账号ID"
  },
  "rawContext": {
    /* 完整 ctx，含 InboundHistory、MediaPath、CommandArgs、ReplyToId 等所有字段 */
  }
}
```

- `message`：常用字段摘要，多数场景够用
- `rawContext`：完整消息上下文，需要更多字段时用（如 `InboundHistory`、`MediaPath`、`CommandArgs`、`ReplyToBody` 等）

## 2. 启用

```bash
export OPENCLAW_INBOUND_INTERCEPT_SCRIPT=/path/to/Interception/intercept-test.js
# 可选：超时（默认 10 秒）
export OPENCLAW_INBOUND_INTERCEPT_TIMEOUT_MS=5000
```

重启 gateway 后生效。示例命令：

```bash
# 若 gateway 以 CLI 运行：先停再启
pkill -9 -f 'openclaw.*gateway' || true
pnpm openclaw gateway run
# 或（全局安装时）
openclaw gateway run
```

macOS 若通过 OpenClaw 应用运行，则通过应用重启即可。

## 3. 输出格式（子进程 stdout 应输出的 JSON）

- `handled: true`：拦截成功，用 `reply` 或 `replies` 回复
- `handled: false` 或不输出：放行，交给 Agent 处理

```json
{ "handled": true, "reply": { "text": "回复内容" } }
// 或
{ "handled": true, "replies": [{ "text": "回复1" }, { "text": "回复2" }] }
// 或
{ "handled": false }
```

## 相关代码

### inbound-script-interceptor.ts

负责执行拦截脚本并解析结果，主要逻辑：

1. **检查启用**：读取 `OPENCLAW_INBOUND_INTERCEPT_SCRIPT`，未设置则返回 `{ handled: false }`
2. **构造输入**：`createInput(ctx)` 将 `ctx` 转为 `{ message, rawContext }`，`message` 为常用字段摘要，`rawContext` 为完整上下文
3. **启动子进程**：`spawn(scriptPath, [], { stdio: ["pipe","pipe","pipe"] })`，无命令行参数
4. **传输入**：将 JSON 写入子进程 stdin，`child.stdin.end()` 关闭
5. **收输出**：监听 stdout 收集脚本输出
6. **超时**：默认 10 秒，可配 `OPENCLAW_INBOUND_INTERCEPT_TIMEOUT_MS`，超时则 SIGKILL
7. **解析**：将 stdout 解析为 `{ handled?, reply?, replies? }`，`normalizeReplies` 统一为 `replies[]`
8. **失败即放行**：脚本异常、超时、非 0 退出、无效 JSON、空 stdout → 返回 `{ handled: false }`，交给 Agent

### dispatch-from-config.ts

在 dispatch 流程中调用 `tryRunInboundScriptInterceptor`，若 `handled` 则直接路由 `replies` 并返回，否则继续走 ACP/Agent 等后续逻辑。
