export type ErrorRecovery = "agent" | "user";

export interface StructuredErrorPayload {
  ok: false;
  error: {
    code: string;
    message: string;
    recovery: ErrorRecovery;
    fix: string;
    details?: Record<string, unknown>;
  };
}

export class HotspotError extends Error {
  public readonly code: string;
  public readonly recovery: ErrorRecovery;
  public readonly fix: string;
  public readonly details?: Record<string, unknown>;

  constructor(params: {
    code: string;
    message: string;
    recovery: ErrorRecovery;
    fix: string;
    details?: Record<string, unknown>;
  }) {
    super(params.message);
    this.name = "HotspotError";
    this.code = params.code;
    this.recovery = params.recovery;
    this.fix = params.fix;
    this.details = params.details;
  }

  toJSON(): StructuredErrorPayload {
    return {
      ok: false,
      error: {
        code: this.code,
        message: this.message,
        recovery: this.recovery,
        fix: this.fix,
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

export function formatError(err: unknown): StructuredErrorPayload {
  if (err instanceof HotspotError) {
    return err.toJSON();
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    ok: false,
    error: {
      code: "INTERNAL_ERROR",
      message,
      recovery: "agent",
      fix: "检查输入参数与运行日志，必要时使用 --data-home 指定独立数据目录重试。",
    },
  };
}
