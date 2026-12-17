import { z } from "zod";

/**
 * A mockup's recordings: short videos of one flow each, which play on a
 * loop where the user can watch but not click (a TV, a library page). Each
 * belongs to one mockup. For `.kim/mockups/gym/classes.html` they are in
 * `.kim/recordings/gym/classes/`: `<id>.json` holds the flow's name,
 * description and steps, and `<id>.mp4`, beside it, the video.
 */

const Target = z.string().trim().min(1).max(300);
/** On any step: which of several matches, where to look, and how long to stay after it. */
const common = {
  nth: z.number().int().min(1).max(200).optional(),
  in: Target.optional(),
  pause: z.number().int().min(0).max(10_000).optional(),
};

export const StepSchema = z.union([
  z.strictObject({ click: Target, ...common }),
  z.strictObject({ hover: Target, ...common }),
  z.strictObject({
    type: z.string().max(500),
    into: Target.optional(),
    ...common,
  }),
  z.strictObject({ select: z.string().max(300), from: Target, ...common }),
  z.strictObject({ press: z.string().min(1).max(40), ...common }),
  z.strictObject({ scroll: Target, ...common }),
  z.strictObject({
    drag: Target,
    to: Target.optional(),
    by: z.tuple([z.number(), z.number()]).optional(),
    ...common,
  }),
  z.strictObject({
    wait: z.union([z.number().int().min(0).max(10_000), Target]),
    ...common,
  }),
]);
export type Step = z.infer<typeof StepSchema>;

const VideoSchema = z.object({
  seconds: z.number().positive(),
  w: z.number().int().positive(),
  h: z.number().int().positive(),
  recordedAt: z.string(),
  /** A hash of what was asked for, so an edited flow is recorded again. */
  flow: z.string().optional(),
  /** The files under .kim/ it was recorded from, by hash: when one changes, the video is out of date. */
  files: z.record(z.string(), z.string()).default({}),
});

export const FlowSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(300),
  /** phone, tablet, desktop or WIDTHxHEIGHT; the mockup's own frame without it. */
  size: z
    .string()
    .regex(/^(phone|tablet|desktop|\d{3,4}x\d{3,4})$/)
    .optional(),
  /** A page of the running app to record in place of the mockup. */
  url: z
    .string()
    .regex(/^https?:\/\//)
    .optional(),
  /** Steps taken before the video starts: signing in, opening the right screen. */
  before: z.array(StepSchema).max(60).optional(),
  /** Absent on a recording made elsewhere and added with --video. */
  steps: z.array(StepSchema).min(1).max(60).optional(),
  video: VideoSchema.optional(),
});
export type Flow = z.infer<typeof FlowSchema>;

/** A recording as a library holds it, with its page. */
export const LibraryRecordingSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/),
  name: z.string().min(1).max(80),
  description: z.string().max(300),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  seconds: z.number().positive(),
  w: z.number().int().positive().max(4_000),
  h: z.number().int().positive().max(4_000),
  /** It shows the mockup as it was before its last change. */
  stale: z.literal(true).optional(),
});
export type LibraryRecording = z.infer<typeof LibraryRecordingSchema>;
