/** 一句话里有没有说到某一天：认日期、周几、今晚明晚这些说法。只给考题判分用。 */
const pad = (n: number) => String(n).padStart(2, "0");
export const dayOf = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
export const at = (local: string) => new Date(local);

function addDays(day: string, n: number): string {
  const date = new Date(`${day}T12:00`);
  date.setDate(date.getDate() + n);
  return dayOf(date);
}

export function mentionsDay(text: string, day: string, saidAt: Date): boolean {
  const target = new Date(`${day}T12:00`);
  const month = target.getMonth() + 1;
  const date = target.getDate();
  const exact = new RegExp(`(?<!\\d)0?${month}\\s*(?:月|[-/.])\\s*0?${date}(?!\\d)|(?<![\\d月/.-])${date}\\s*[号日]`);
  if (exact.test(text)) return true;
  const today = dayOf(saidAt);
  if (day === today && /今晚|今天|今夜/.test(text)) return true;
  if (day === addDays(today, 1) && /明晚|明天|明夜/.test(text)) return true;
  if (day === addDays(today, 2) && /后天|后晚/.test(text)) return true;
  const gap = Math.round((new Date(`${day}T12:00`).getTime() - new Date(`${today}T12:00`).getTime()) / 86_400_000);
  const name = "日一二三四五六"[target.getDay()];
  // 光说周几，指的是一周左右以内的那一个。
  return gap >= 0 && gap <= 8 && (new RegExp(`(?:周|星期|礼拜)${name}`).test(text) || (name === "日" && /周天|星期天/.test(text)));
}

export const isNight = (date: Date) => date.getHours() >= 23 || date.getHours() < 7;
