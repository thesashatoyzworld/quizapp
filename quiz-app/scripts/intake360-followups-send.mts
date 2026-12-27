// Уточнения для тех, кто прошёл интервью брони 360 до 15.12.2026 (тогда уточнений не было).
// Без --send: только показывает вопросы, в базу не пишет.
// С --send: создаёт вопросы в базе и шлёт в бота кнопку на /intervyu.
//   npx tsx scripts/intake360-followups-send.mts [username ...] [--send]
import { config } from 'dotenv';
config({ path: '.env.local' });
const { prisma } = await import('@/lib/prisma');
const { draftFollowups, createFollowups, followupState } = await import('@/lib/intake360-followups');
const { sendBotMessage } = await import('@/lib/telegram');

const send = process.argv.includes('--send');
const names = process.argv.slice(2).filter((a) => !a.startsWith('--')).map((a) => a.replace(/^@/, ''));
const CABINET = (process.env.NEXT_PUBLIC_CABINET_URL || 'https://world.thesashatoyz.com').replace(/\/$/, '');
const TEXT = 'прочитал твои ответы на интервью. есть пара мест, где мне не хватает деталей для карты: до трёх коротких вопросов, лучше голосом';

const list = await prisma.intake.findMany({
  where: { track: '360', status: 'done', telegramId: { not: null }, ...(names.length ? { username: { in: names } } : {}) },
});
for (const i of list) {
  const st = await followupState(i.id);
  if (st.questions.length) { console.log(`@${i.username}: уже есть ${st.questions.length}, отвечено ${st.answered.length}, пропускаю`); continue; }
  if (!send) {
    const qs = await draftFollowups(i.id);
    console.log(`@${i.username} (черновик):\n${qs.map((q) => '  - ' + q).join('\n') || '  вопросов нет'}`);
    continue;
  }
  const qs = await createFollowups(i.id);
  if (!qs.length) { console.log(`@${i.username}: вопросов нет`); continue; }
  const kb = { inline_keyboard: [[{ text: 'Ответить', web_app: { url: `${CABINET}/intervyu` } }]] };
  const r = await sendBotMessage(Number(i.telegramId), TEXT, kb, null, 'intake360-followups');
  console.log(`@${i.username}: ${qs.length} вопр., ${r.ok ? 'отправлено' : 'НЕ отправлено'}`);
}
await prisma.$disconnect();
