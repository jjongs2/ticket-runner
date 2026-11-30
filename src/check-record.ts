/**
 * The Check record: what the pipeline's recorder wrote when a code Stage ran
 * the Checks through it, and the rules that decide whether verify may grade a
 * criterion on it (ADR-0005).
 *
 * The pipeline still starts no Check on a Ticket's branch. A code Stage runs
 * them, through the recorder, and the pipeline only reads what came back: each
 * Check's exit code, and the tree at `HEAD` and whether the worktree was
 * clean, read before the first Check and again after the last.
 */

import { join } from "node:path";
import { z } from "zod";
import type { StageName } from "./ports/agent-runner.js";

/** The two Stages that write code, and so the two given the recorder. */
export type CodeStage = Extract<StageName, "implement" | "fix">;

/** Whether a Stage is one that writes code, and so one given the recorder. */
export function isCodeStage(stage: StageName): stage is CodeStage {
  return stage === "implement" || stage === "fix";
}

/** Where the recorder a code Stage is given is written, by its absolute path when `logDir` is one. */
export function recorderPath(logDir: string, stage: CodeStage): string {
  return join(logDir, `${stage}.record-checks`);
}

/** Where the recorder writes the Check record of a code Stage. */
export function checkRecordPath(logDir: string, stage: CodeStage): string {
  return join(logDir, `${stage}.check-record.json`);
}

/**
 * What the recorder needs beyond the Checks' time limit for itself: starting
 * up, and the two readings of the worktree either side of the Checks.
 */
const RECORDER_MARGIN_MS = 60_000;

/**
 * The Bash cap every Stage runs with where the config names any Check, in
 * milliseconds: above the number of Check commands times the time limit each
 * one runs under, so one Bash call can run every Check through the recorder.
 * Nothing where the config names none.
 *
 * The CLI caps a single Bash call at ten minutes unless `BASH_MAX_TIMEOUT_MS`
 * raises it, and one Target's suite alone took nine.
 */
export function bashCapMs(checks: readonly string[], checkTimeoutMinutes: number): number | undefined {
  if (checks.length === 0) return undefined;
  return checks.length * checkTimeoutMinutes * 60_000 + RECORDER_MARGIN_MS;
}

/** One reading of the worktree: the tree at `HEAD`, and whether nothing was uncommitted. */
const readingSchema = z.object({
  /** Nothing where git could not say. */
  tree: z.string().nullable(),
  clean: z.boolean(),
});

const checkRunSchema = z.object({
  command: z.string(),
  /** Nothing for a Check the time limit killed, which counts as failed. */
  exitCode: z.number().int().nullable(),
  timedOut: z.boolean(),
});

const recordSchema = z.object({
  before: readingSchema,
  checks: z.array(checkRunSchema),
  after: readingSchema,
});

/** A Check record as the recorder writes it. */
export type CheckRecord = z.infer<typeof recordSchema>;
export type CheckRun = z.infer<typeof checkRunSchema>;
export type WorktreeReading = z.infer<typeof readingSchema>;

/**
 * A valid record as verify is given it: which code Stage wrote it, the tree
 * both its readings had, and each Check's exit code.
 */
export interface GivenCheckRecord {
  stage: CodeStage;
  tree: string;
  checks: CheckRun[];
}

/** What a record is held to: the configured Checks, and the tree of the branch tip verify grades. */
export interface RecordTerms {
  checks: readonly string[];
  tree: string;
}

/**
 * The record, where verify may grade on it: it holds an exit code of 0 for
 * every configured Check, the worktree was clean at both readings, and both
 * readings of the tree are the branch tip's. Nothing otherwise, and nothing
 * for anything that is not a record at all.
 *
 * Whether the Ticket's last code Stage in this Run wrote it is the caller's to
 * know: it hands in only that Stage's record.
 */
export function validCheckRecord(raw: unknown, { checks, tree }: RecordTerms): CheckRecord | undefined {
  const parsed = recordSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const record = parsed.data;
  if (checks.length === 0) return undefined;
  const passed = checks.every((command) => {
    const runs = record.checks.filter((run) => run.command === command);
    return runs.length > 0 && runs.every((run) => run.exitCode === 0 && !run.timedOut);
  });
  if (!passed) return undefined;
  const onTip = (reading: WorktreeReading) => reading.clean && reading.tree === tree;
  return onTip(record.before) && onTip(record.after) ? record : undefined;
}
