// Structured JSON logs (pino). Every request log line carries its trace id, so one conversation turn can be followed
// across retrieval, tool calls and model calls. Ship stdout to any log stack (CloudWatch, ELK, Loki, Datadog).
import pino from 'pino';
import { config } from '../config.ts';

export const log = pino({
  level: config.LOG_LEVEL,
  base: { app: 'tara' },
  redact: { paths: ['req.headers.authorization', '*.phone', '*.apiKey'], censor: '[redacted]' },
});
