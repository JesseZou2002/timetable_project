import type { ScheduleStorage } from "../models/index.js";
import { fail } from "./errors.js";
import { parse, storageSchema } from "./validation.js";

export const STORAGE_KEY = "ubc-timetable:v1";

/** Compatible with browser localStorage; injected to avoid accessing it during SSR. */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** One instance per HTTP owner, or per isolated test. Not durable. */
export function createMemoryStorage(): KeyValueStorage {
  const values = new Map<string, string>();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } };
}

export function readSchedules(storage: KeyValueStorage): ScheduleStorage {
  let raw: string | null;
  try { raw = storage.getItem(STORAGE_KEY); } catch { return fail("STORAGE_UNAVAILABLE", "无法读取课表存储。"); }
  if (raw === null) return { schemaVersion: 1, schedules: [] };
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return fail("STORAGE_CORRUPTED", "已保存的课表不是有效 JSON；原始数据已保留。"); }
  return parse(storageSchema, value, "STORAGE_CORRUPTED");
}

export function writeSchedules(storage: KeyValueStorage, value: ScheduleStorage): void {
  const validated = parse(storageSchema, value, "STORAGE_CORRUPTED");
  try { storage.setItem(STORAGE_KEY, JSON.stringify(validated)); } catch { fail("STORAGE_UNAVAILABLE", "课表保存失败。"); }
}
