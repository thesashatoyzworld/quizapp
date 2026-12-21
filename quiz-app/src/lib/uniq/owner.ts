// Who runs the Уникализатор and gets its notices (feedback from the page, «server down» alerts):
// Danya. Sasha reads the same things through the MCP (uniq_feedback, uniq_stats) and the events table.
// Vercel env is frozen during the Meta app review, hence the default in code.
export const UNIQ_OWNER_TG = Number(process.env.UNIQ_OWNER_TG || '837634819');

/** Events that mark a person as a Уникализатор user. Their messages to the bot are about it (54 of 60 in Nov-Dec). */
export const UNIQ_PERSON_EVENTS = ['uniq_start', 'uniq_open', 'uniq_feedback', 'uniq_bc_sent'];
