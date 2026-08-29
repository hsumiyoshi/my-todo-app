import { createDAVClient } from "tsdav";
import * as ical from "node-ical";

/** node-icalのVEVENTから使うフィールドだけの最小型 */
interface VEventLike {
  type?: string;
  summary?: unknown;
  start?: Date & { dateOnly?: boolean };
  end?: Date;
  datetype?: string;
  rrule?: { between(after: Date, before: Date, inc: boolean): Date[] } | null;
}

/**
 * 家族カレンダー連携(iCloud CalDAV・読み取り専用)。
 * 見えるのは接続したApple IDのカレンダーと、共有されているカレンダーだけ。
 *
 * 環境変数:
 *   APPLE_ID            Apple ID(メールアドレス)
 *   APPLE_APP_PASSWORD  App用パスワード(appleid.apple.com で発行)
 *   FAMILY_CAL_NAMES    対象カレンダー表示名(カンマ区切り)。未設定なら全カレンダー
 *   CALDAV_URL          既定 https://caldav.icloud.com(テスト用に差し替え可)
 */

export interface FamilyEvent {
  title: string;
  start: string; // ISO
  end: string | null;
  allDay: boolean;
  calendar: string;
}

export function familyCalConfigured(): boolean {
  return !!(process.env.APPLE_ID && process.env.APPLE_APP_PASSWORD);
}

interface Cache {
  at: number;
  events: FamilyEvent[];
  calendars: string[];
}

let cache: Cache | null = null;
const CACHE_TTL_MS = 15 * 60 * 1000;

async function client() {
  return createDAVClient({
    serverUrl: process.env.CALDAV_URL ?? "https://caldav.icloud.com",
    credentials: {
      username: process.env.APPLE_ID!,
      password: process.env.APPLE_APP_PASSWORD!,
    },
    authMethod: "Basic",
    defaultAccountType: "caldav",
  });
}

/** 接続確認用: 見えているカレンダーの表示名一覧 */
export async function listCalendarNames(): Promise<string[]> {
  const dav = await client();
  const calendars = await dav.fetchCalendars();
  return calendars.map((c) => String(c.displayName ?? c.url));
}

function expandEvents(
  icsData: string,
  calendarName: string,
  rangeStart: Date,
  rangeEnd: Date
): FamilyEvent[] {
  const out: FamilyEvent[] = [];
  let parsed: Record<string, unknown>;
  try {
    parsed = ical.sync.parseICS(icsData) as unknown as Record<string, unknown>;
  } catch {
    return out;
  }
  for (const item of Object.values(parsed) as VEventLike[]) {
    if (item.type !== "VEVENT") continue;
    const ev = item;
    const durationMs =
      ev.end && ev.start ? ev.end.getTime() - ev.start.getTime() : 0;
    const isAllDay = ev.start?.dateOnly === true || ev.datetype === "date";

    const pushIfInRange = (start: Date) => {
      if (start >= rangeEnd || new Date(start.getTime() + durationMs) < rangeStart) return;
      out.push({
        title: String(ev.summary ?? "(無題)"),
        start: start.toISOString(),
        end: durationMs > 0 ? new Date(start.getTime() + durationMs).toISOString() : null,
        allDay: isAllDay,
        calendar: calendarName,
      });
    };

    if (ev.rrule) {
      // 繰り返し予定は期間内の発生分だけ展開する
      try {
        for (const occurrence of ev.rrule.between(rangeStart, rangeEnd, true)) {
          pushIfInRange(occurrence);
        }
      } catch {
        // rruleの解釈に失敗した予定は初回だけ扱う
        if (ev.start) pushIfInRange(ev.start);
      }
    } else if (ev.start) {
      pushIfInRange(ev.start);
    }
  }
  return out;
}

/** 今後daysAhead日分の家族予定(15分キャッシュ)。未設定なら空 */
export async function fetchFamilyEvents(daysAhead = 14): Promise<{
  events: FamilyEvent[];
  calendars: string[];
}> {
  if (!familyCalConfigured()) return { events: [], calendars: [] };
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return { events: cache.events, calendars: cache.calendars };
  }

  const dav = await client();
  const calendars = await dav.fetchCalendars();
  const nameFilter = (process.env.FAMILY_CAL_NAMES ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const targets = calendars.filter(
    (c) =>
      nameFilter.length === 0 || nameFilter.includes(String(c.displayName ?? ""))
  );

  const rangeStart = new Date();
  rangeStart.setHours(0, 0, 0, 0);
  const rangeEnd = new Date(rangeStart.getTime() + daysAhead * 86400000);

  const events: FamilyEvent[] = [];
  for (const cal of targets) {
    try {
      const objects = await dav.fetchCalendarObjects({
        calendar: cal,
        timeRange: { start: rangeStart.toISOString(), end: rangeEnd.toISOString() },
      });
      for (const obj of objects) {
        if (obj.data) {
          events.push(
            ...expandEvents(String(obj.data), String(cal.displayName ?? ""), rangeStart, rangeEnd)
          );
        }
      }
    } catch (err) {
      console.error(`familycal: fetch failed for ${cal.displayName}:`, err);
    }
  }
  events.sort((a, b) => a.start.localeCompare(b.start));

  cache = {
    at: Date.now(),
    events,
    calendars: calendars.map((c) => String(c.displayName ?? c.url)),
  };
  return { events, calendars: cache.calendars };
}
