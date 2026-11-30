import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PERF_NOTICE_IDS } from '../../perf-notices/perf-notice-settings'

export const PERF_NOTICE_OUTCOMES = ['accepted', 'not_now', 'dont_show_again'] as const
export const AGENT_HISTORY_BACKFILL_CHOICES = ['delete', 'keep', 'dismiss'] as const
export const AGENT_HISTORY_BACKFILL_SOURCES = ['toast', 'settings'] as const

// The notice only: no sizes, counts or paths from the reading that triggered it.
export const perfNoticeShownSchema = lazyZodSchema(() =>
  z.object({ notice_id: z.enum(PERF_NOTICE_IDS) }).strict()
)

export const perfNoticeOutcomeSchema = lazyZodSchema(() =>
  z.object({ notice_id: z.enum(PERF_NOTICE_IDS), outcome: z.enum(PERF_NOTICE_OUTCOMES) }).strict()
)

export const agentHistoryBackfillPromptOutcomeSchema = lazyZodSchema(() =>
  z
    .object({
      choice: z.enum(AGENT_HISTORY_BACKFILL_CHOICES),
      source: z.enum(AGENT_HISTORY_BACKFILL_SOURCES)
    })
    .strict()
)
