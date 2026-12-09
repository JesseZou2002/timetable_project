import type { ApiResponse, Schedule, Section } from "../src/models/index.js";

interface SelectionApi {
  add(schedule: Schedule, sectionId: string, color: string): Promise<ApiResponse<Schedule>>;
  remove(schedule: Schedule, itemId: string): Promise<ApiResponse<Schedule>>;
  replace(schedule: Schedule, itemId: string, sectionId: string): Promise<ApiResponse<Schedule>>;
}

/** Toggle off the selected Section, or select one Section per course/component. */
export async function toggleSection(
  api: SelectionApi,
  schedule: Schedule,
  section: Section,
  sections: ReadonlyMap<string, Section>,
  color: string,
): Promise<ApiResponse<Schedule>> {
  const selected = schedule.items.find(item => item.sectionId === section.id);
  if (selected) return api.remove(schedule, selected.id);

  const sameGroup = schedule.items.filter(item => {
    const existing = sections.get(item.sectionId);
    return existing?.courseId === section.courseId && existing.component === section.component;
  });
  const previous = sameGroup[0];
  if (!previous) return api.add(schedule, section.id, color);

  // PATCH preserves the existing item's color/note and swaps the Section atomically.
  let result = await api.replace(schedule, previous.id, section.id);

  // Older plans may already contain multiple Sections in this group. Remove
  // remaining alternatives only when the user explicitly selects a new one.
  for (const alternative of sameGroup.slice(1)) {
    result = await api.remove(result.data, alternative.id);
  }

  return result;
}
