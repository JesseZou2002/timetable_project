import type { CourseRequirement, PrereqExpr } from "../models/index.js";

export function normalizeCourseCode(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toUpperCase();
}

export function calendarSubjectUrl(subject: string): string {
  const match = /^([A-Z][A-Z0-9]*)_([VO])$/.exec(normalizeCourseCode(subject));
  if (!match) throw new Error("Expected a subject with a campus suffix (e.g. CPSC_V or COSC_O).");

  const [, name, suffix] = match;
  const campus = suffix === "V" ? "vancouver" : "okanagan";
  return "https://" + campus + ".calendar.ubc.ca/course-descriptions/subject/" + (name! + suffix).toLowerCase();
}

// The calendar emits UTF-8 text with named entities for common punctuation and symbols.
const namedEntities: Readonly<Record<string, string>> = {
  amp: "&", apos: "'", quot: '"', lt: "<", gt: ">", nbsp: "\u00a0",
  ensp: "\u2002", emsp: "\u2003", thinsp: "\u2009",
  ndash: "–", mdash: "—", minus: "−", hyphen: "‐", shy: "\u00ad",
  lsquo: "‘", rsquo: "’", sbquo: "‚", ldquo: "“", rdquo: "”", bdquo: "„",
  laquo: "«", raquo: "»", hellip: "…", middot: "·", bull: "•",
  deg: "°", plusmn: "±", times: "×", divide: "÷", le: "≤", ge: "≥",
  copy: "©", reg: "®", trade: "™", micro: "µ", eacute: "é", Eacute: "É",
  agrave: "à", egrave: "è", ecirc: "ê", ccedil: "ç", ouml: "ö", uml: "¨",
};

export function plainText(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, "").replace(/<br\b[^>]*>/gi, " ").replace(/<[^>]+>/g, "")
    .replace(/&(#(?:x[\da-f]+|\d+)|[a-z][a-z\d]*);/gi, (entity, name: string) => {
      if (!name.startsWith("#")) return Object.hasOwn(namedEntities, name) ? namedEntities[name]! : entity;
      const hex = name[1]?.toLowerCase() === "x";
      const point = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      return point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff)
        ? String.fromCodePoint(point)
        : "\ufffd";
    }).replace(/\s+/g, " ").trim();
}

type Token = PrereqExpr | "one" | "all" | "either" | "and" | "or" | "," | ";" | "." | "(" | ")" | "label";

function tokenize(text: string, defaultSubject: string, knownCodes?: Set<string>) {
  const [subject = "", ownNumber] = defaultSubject.split(" ");
  const campus = /_[VO]$/.exec(subject)?.[0] ?? "_V";
  const self = ownNumber ? subject + " " + ownNumber : undefined;
  const tokens: Token[] = [];
  const references = new Set<string>();
  let previousSubject = "";
  let previousEnd = 0;

  // Calendar links and grade thresholds are prose. Keep separators and numbered labels.
  text = text.replace(/\b(?:at least|one of|all of|both(?: of)?|either|and|or|higher|above|better|equivalent|level)\b/gi,
    (word) => word.toLowerCase());
  const pattern = /https?:\/\/[^\s)\]]+|\b([A-Z][A-Z0-9]*?(?:_[VO])?)\s*(\d{3}[A-Z]?)\b(?!%|[-\s]+level\b)|\b(\d{3}[A-Z]?)\b(?!%|[-\s]+level\b)|\(([a-zA-Z])\)|\b([a-zA-Z])\)|\b((?:at least\s+)?one of|all of|both(?: of)?|either|and|or(?!\s+(?:higher|above|better|equivalent)\b))\b|[(),;\/]|\.(?=\s|$)/g;
  for (const match of text.matchAll(pattern)) {
    const [value = "", prefix, fullNumber, shortNumber, label, bareLabel, cue] = match;
    if (value.startsWith("http")) continue;
    if (fullNumber || shortNumber) {
      const gap = text.slice(previousEnd, match.index);
      const abbreviated = previousSubject && /^\s*(?:,\s*(?:(?:or|and)\s+)?|(?:or|and)\s+|\/\s*)$/i.test(gap);
      if (!fullNumber && !abbreviated) continue;

      const number = (fullNumber ?? shortNumber)!.toUpperCase();
      let courseSubject = prefix?.toUpperCase() ?? previousSubject;
      if (prefix && !/_[VO]$/.test(courseSubject)) {
        const preferred = courseSubject + campus;
        const alternate = courseSubject + (campus === "_V" ? "_O" : "_V");
        courseSubject = !knownCodes?.has(preferred + " " + number) && knownCodes?.has(alternate + " " + number)
          ? alternate : preferred;
      }
      previousSubject = courseSubject;
      previousEnd = match.index + value.length;
      const code = courseSubject + " " + number;
      if (code !== self) {
        references.add(code);
        tokens.push({ type: "course", code });
      }
    } else if (label || bareLabel) {
      tokens.push("label");
    } else if (cue) {
      const keyword = cue.toLowerCase();
      tokens.push(keyword.endsWith("one of") ? "one" : /^(all|both)/.test(keyword) ? "all" : keyword as Token);
    } else {
      tokens.push(value === "/" ? "or" : value as Token);
    }
  }

  return { tokens, references };
}

function combine(type: "and" | "or", parts: (PrereqExpr | null)[]): PrereqExpr | null {
  const seen = new Set<string>();
  const items = parts.flatMap((part) => part?.type === type ? part.items : part ? [part] : [])
    .filter((part) => {
      if (part.type !== "course") return true;
      if (seen.has(part.code)) return false;
      seen.add(part.code);
      return true;
    });
  if (!items.length) return null;
  return items.length === 1 ? items[0]! : { type, items };
}

function isCue(token: Token | undefined) {
  return token === "all" || token === "one" || token === "either";
}

function parseClause(tokens: Token[]): PrereqExpr | null {
  const meaningful = tokens.findIndex((token) => typeof token === "object" || isCue(token) || token === "label");
  if (meaningful < 0) return null;
  tokens = tokens.slice(meaningful);

  // A labeled group can follow an ordinary clause, as in "A and either (a) B or (b) C".
  const labels = tokens.flatMap((token, index) => token === "label" ? [index] : []);
  if (labels.length > 1) {
    const first = labels[0]!;
    const cueIndex = isCue(tokens[first - 1]) ? first - 1 : first;
    const cue = tokens[cueIndex];
    const branches = labels.map((start, index) => tokens.slice(start + 1, labels[index + 1]));
    const isChoice = cue === "one" || cue === "either"
      || (cue !== "all" && branches.slice(0, -1).some((branch) => branch.at(-1) === "or"));
    const items = branches.map(parseClause).filter((item) => item !== null);
    const group = combine(isChoice ? "or" : "and", items);
    const prefix = tokens.slice(0, cueIndex);
    return combine(prefix.at(-1) === "or" ? "or" : "and", [parseClause(prefix), group]);
  }

  const separator = tokens.findIndex((token, index) => token === ";" && tokens[index + 1] !== "or");
  if (separator >= 0) {
    return combine("and", [parseClause(tokens.slice(0, separator)), parseClause(tokens.slice(separator + 1))]);
  }

  // An explicit list introducer starts a new clause when it follows an operand.
  const nextCue = tokens.findIndex((token, index) => index > 0 && isCue(token));
  if (nextCue > 0) {
    const prefix = tokens.slice(0, nextCue);
    return combine(prefix.at(-1) === "or" ? "or" : "and",
      [parseClause(prefix), parseClause(tokens.slice(nextCue))]);
  }

  const listMode = tokens[0];
  const items: PrereqExpr[] = [];
  let alternatives: PrereqExpr[] = [];
  let operator: "and" | "or" = "and";
  for (const token of tokens) {
    if (token === "or" || (listMode === "one" && (token === "," || token === "and"))) {
      operator = "or";
    } else if (token === "and" || token === "," || token === ";") {
      if (operator !== "or") operator = "and";
    } else if (typeof token === "object") {
      if (operator === "and" && alternatives.length) {
        items.push(combine("or", alternatives)!);
        alternatives = [];
      }
      alternatives.push(token);
      operator = "and";
    }
  }
  return combine("and", [...items, combine("or", alternatives)]);
}

function parseTokens(tokens: Token[]): PrereqExpr | null {
  const clauses: (PrereqExpr | null)[] = [];
  let clause: Token[] = [];
  const parents: Token[][] = [];

  function finishSentence() {
    const expression = parseClause(clause);
    if (expression) {
      clauses.push(clause[0] === "or" && clauses.length
        ? combine("or", [clauses.pop()!, expression]) : expression);
    }
    clause = [];
  }

  for (const token of tokens) {
    if (token === "(") {
      parents.push(clause);
      clause = [];
    } else if (token === ")" && parents.length) {
      const nested = parseClause(clause);
      clause = parents.pop()!;
      if (nested) clause.push(nested);
    } else if (token === "." && !parents.length) {
      finishSentence();
    } else if (token !== ")") {
      clause.push(token);
    }
  }
  for (const parent of parents.reverse()) clause = [...parent, ...clause];
  finishSentence();
  return combine("and", clauses);
}

function hasClass(attributes: string, name: string): boolean {
  const match = /(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attributes);
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").split(/\s+/).includes(name);
}

const exclusionClause = /\b(?:credit (?:will (?:only )?(?:not )?be (?:granted|given|allowed)|cannot be (?:obtained|granted)) for (?:(?:only )?one of|both)\b|only one of\b[^.;!?]+?\bmay be taken for credit\b|not (?:open to|for(?: credit for)?) students (?:with (?:existing )?credit|who have credit) for\b|students (?:who obtain (?:UBC )?credit|with credit) for\b[^.;!?]+?\bcannot\b[^.;!?]+?\bobtain credit for\b|credit exclusions?\s*:).*?(?:[.;!?](?=\s|$)|(?=\s*(?:\[\d|\b(?:pre[-\s]?requisites?|co[-\s]?requisites?|equivalency|credit exclusions?)\s*:|$)))/gi;

export function parseCalendarSubjectHtml(
  html: string,
  subject: string,
  options?: { updatedAt?: string; knownCodes?: Set<string> },
): CourseRequirement[] {
  const canonicalSubject = normalizeCourseCode(subject);
  const updatedAt = options?.updatedAt ?? new Date().toISOString();
  const headings = /<h3\b([^>]*)>([\s\S]*?)<\/h3>/gi;
  const followingParagraph = /\s*(?:<!--[\s\S]*?-->\s*)*<p\b([^>]*)>([\s\S]*?)<\/p>/iy;
  const courses = new Map<string, CourseRequirement>();

  for (const match of html.matchAll(headings)) {
    const [tag, headingAttrs = "", heading = ""] = match;
    if (!hasClass(headingAttrs, "text-lg")) continue;
    const parts = /^([A-Z][A-Z0-9]*_[VO])\s+(\d{3}[A-Z]?)\s*(?:\(([^)]*)\)\s*)?(.+)$/i.exec(plainText(heading));
    if (!parts || parts[1]?.toUpperCase() !== canonicalSubject) continue;
    followingParagraph.lastIndex = tag.length + match.index;
    const paragraph = followingParagraph.exec(html);
    if (!paragraph || !hasClass(paragraph[1]!, "mt-0")) continue;

    const number = parts[2]!.toUpperCase();
    const credits = parts[3]?.trim() || null;
    const title = parts[4]!.trim();
    const code = canonicalSubject + " " + number;
    const description = plainText(paragraph[2]!) || null;
    const prerequisite = /\bpre[-\s]?requisites?\s*:\s*(.*?)(?=\s*(?:\bco[-\s]?requisites?\s*:|\bequivalency\s*:|\bthis course is not eligible for credit\s*\/\s*d\s*\/\s*fail\b)|$)/i.exec(description ?? "");
    const prereqText = prerequisite?.[1]?.split(exclusionClause, 1)[0]?.trim() || null;
    const { tokens, references } = tokenize(prereqText ?? "", code, options?.knownCodes);
    const clauses = [...(description ?? "").matchAll(exclusionClause)].map(([clause]) => clause.trim());
    const exclusions = new Set(clauses.flatMap(clause => [...tokenize(clause, code, options?.knownCodes).references]));
    courses.set(code, {
      code, subject: canonicalSubject, number, title, credits, description,
      prereqText, prereqExpr: parseTokens(tokens), prerequisites: [...references],
      exclusionText: clauses.join(" ") || null, exclusions: [...exclusions], updatedAt,
    });
  }

  return [...courses.values()];
}
