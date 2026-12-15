// Who runs the Уникализатор and gets its notices (feedback from the page, «server down» alerts):
// Danya. Sasha reads the same things through the MCP (uniq_feedback, uniq_stats) and the events table.
// Vercel env is frozen during the Meta app review, hence the default in code.
export const UNIQ_OWNER_TG = Number(process.env.UNIQ_OWNER_TG || '837634819');
