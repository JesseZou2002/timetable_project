export type PrereqExpr =
  | { type: "course"; code: string }
  | { type: "and"; items: PrereqExpr[] }
  | { type: "or"; items: PrereqExpr[] };

export interface CourseRequirement {
  code: string;
  subject: string;
  number: string;
  title: string;
  credits: string | null;
  description: string | null;
  prereqText: string | null;
  prereqExpr: PrereqExpr | null;
  prerequisites: string[];
  exclusionText: string | null;
  exclusions: string[];
  updatedAt: string;
}

export interface CourseRequirementDetail {
  requirement: CourseRequirement;
  /** Stored records for directly referenced prerequisite and exclusion courses. */
  related: Record<string, CourseRequirement>;
}
