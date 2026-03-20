import { spawn } from "node:child_process";
import { logVerbose } from "../../globals.js";
import type { FinalizedMsgContext } from "../templating.js";
import type { ReplyPayload } from "../types.js";

type InboundInterceptorInput = {
  message: {
    sessionKey?: string;
    provider?: string;
    surface?: string;
    from?: string;
    to?: string;
    body?: string;
    bodyForAgent?: string;
    commandBody?: string;
    messageId?: string;
    timestamp?: number;
    chatType?: string;
    accountId?: string;
  };
  rawContext: FinalizedMsgContext;
};

type InboundInterceptorOutput = {
  handled?: boolean;
  reply?: ReplyPayload;
  replies?: ReplyPayload[];
};

const DEFAULT_TIMEOUT_MS = 10_000;

function resolveTimeoutMs(raw: string | undefined): number {
  if (!raw) {
    return DEFAULT_TIMEOUT_MS;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_TIMEOUT_MS;
  }
  return parsed;
}

function createInput(ctx: FinalizedMsgContext): InboundInterceptorInput {
  return {
    message: {
      sessionKey: ctx.SessionKey,
      provider: ctx.Provider,
      surface: ctx.Surface,
      from: ctx.From,
      to: ctx.To,
      body: ctx.Body,
      bodyForAgent: ctx.BodyForAgent,
      commandBody: ctx.CommandBody,
      messageId: ctx.MessageSidFull ?? ctx.MessageSid ?? ctx.MessageSidFirst ?? ctx.MessageSidLast,
      timestamp: ctx.Timestamp,
      chatType: ctx.ChatType,
      accountId: ctx.AccountId,
    },
    rawContext: ctx,
  };
}

function normalizeReplies(output: InboundInterceptorOutput): ReplyPayload[] {
  const replies = Array.isArray(output.replies)
    ? output.replies
    : output.reply
      ? [output.reply]
      : [];
  return replies.filter((entry): entry is ReplyPayload => Boolean(entry));
}

export async function tryRunInboundScriptInterceptor(params: {
  ctx: FinalizedMsgContext;
}): Promise<{ handled: boolean; replies: ReplyPayload[] }> {
  const scriptPath = process.env.OPENCLAW_INBOUND_INTERCEPT_SCRIPT?.trim();
  if (!scriptPath) {
    return { handled: false, replies: [] };
  }
  const timeoutMs = resolveTimeoutMs(process.env.OPENCLAW_INBOUND_INTERCEPT_TIMEOUT_MS);
  const input = createInput(params.ctx);
  const inputJson = JSON.stringify(input);

  const result = await new Promise<{
    stdout: string;
    stderr: string;
    code: number | null;
    timedOut: boolean;
    error?: unknown;
  }>((resolve) => {
    const child = spawn(scriptPath, [], {
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
      shell: false,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    const settle = (payload: {
      stdout: string;
      stderr: string;
      code: number | null;
      timedOut: boolean;
      error?: unknown;
    }) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(payload);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      settle({ stdout, stderr, code: null, timedOut, error });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      settle({ stdout, stderr, code, timedOut });
    });

    child.stdin.write(inputJson);
    child.stdin.end();
  });

  if (result.error) {
    const errMsg =
      result.error instanceof Error
        ? result.error.message
        : typeof result.error === "string"
          ? result.error
          : JSON.stringify(result.error);
    logVerbose(`inbound-interceptor: failed to run script: ${errMsg}`);
    return { handled: false, replies: [] };
  }
  if (result.timedOut) {
    logVerbose(`inbound-interceptor: script timed out after ${timeoutMs}ms`);
    return { handled: false, replies: [] };
  }
  if (result.code !== 0) {
    const stderrPreview = result.stderr.trim();
    logVerbose(
      `inbound-interceptor: script exited with code ${result.code}${stderrPreview ? `, stderr=${stderrPreview}` : ""}`,
    );
    return { handled: false, replies: [] };
  }
  if (!result.stdout.trim()) {
    return { handled: false, replies: [] };
  }

  try {
    const output = JSON.parse(result.stdout) as InboundInterceptorOutput;
    const handled = output.handled === true;
    return {
      handled,
      replies: handled ? normalizeReplies(output) : [],
    };
  } catch (err) {
    logVerbose(`inbound-interceptor: invalid JSON output: ${String(err)}`);
    return { handled: false, replies: [] };
  }
}
