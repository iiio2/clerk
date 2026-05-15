import { anthropic } from "@ai-sdk/anthropic";

export const MODEL_FAST_ID = "claude-haiku-4-5-20251001";
export const MODEL_SMART_ID = "claude-opus-4-7";

export const claudeFast = anthropic(MODEL_FAST_ID);
export const claudeSmart = anthropic(MODEL_SMART_ID);
