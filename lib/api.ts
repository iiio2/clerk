import type { NextApiRequest, NextApiResponse } from "next";
import { ZodError, type ZodType } from "zod";

import { ensureMigrated } from "@/lib/db";

type Method = "GET" | "POST" | "PATCH" | "DELETE" | "PUT";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function respondError(res: NextApiResponse, err: unknown): void {
  if (err instanceof ApiError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({ error: "validation_failed", details: err.flatten() });
    return;
  }
  const message = err instanceof Error ? err.message : "internal_error";
  console.error("[api] unhandled error", err);
  res.status(500).json({ error: message });
}

export function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  return schema.parse(body);
}

/**
 * Wraps a Pages Router handler so:
 *   - migrations run before the first request
 *   - method is enforced (returns 405 on mismatch)
 *   - thrown errors funnel through respondError
 */
export function methodHandler(
  handlers: Partial<
    Record<Method, (req: NextApiRequest, res: NextApiResponse) => Promise<void> | void>
  >,
) {
  return async (req: NextApiRequest, res: NextApiResponse) => {
    try {
      await ensureMigrated();
      const fn = handlers[req.method as Method];
      if (!fn) {
        res.setHeader("Allow", Object.keys(handlers).join(", "));
        res.status(405).json({ error: "method_not_allowed" });
        return;
      }
      await fn(req, res);
    } catch (err) {
      respondError(res, err);
    }
  };
}
