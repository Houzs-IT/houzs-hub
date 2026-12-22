// Fails CI when code drifts from docs/code-rules.md. Only rules main passes with zero exceptions live here.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const CODE_DIRS = ["backend/src/", "backend/scripts/", "backend/test/", "frontend/src/", "scripts/"];
const CODE_EXTENSIONS = /\.(ts|tsx|js|mjs|mts|cjs)$/;
const TEXT_EXTENSIONS = /\.(ts|tsx|js|mjs|mts|cjs|json|ya?ml|md|css|html|sql)$/;
const DASH_EXEMPT_FILES = new Set(["TODO.md"]);
const EM_OR_EN_DASH = new RegExp("[\\u2013\\u2014]");
const KEBAB_FILE_NAME = /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+)+$/;
const COMPONENT_FILE_NAME = /^[A-Z][A-Za-z0-9]*\.tsx$/;
const FOLDERS_WITHOUT_LOOSE_FILES = ["backend/src/routes/", "frontend/src/pages/"];
const ANY_WAIVER_WITH_REASON = /eslint-disable-next-line @typescript-eslint\/no-explicit-any -- \S/;

const LINE_RULES = [
  { pattern: EM_OR_EN_DASH, message: "em or en dash: use a comma, colon, full stop or ' - '", appliesTo: isDashChecked },
  { pattern: /^\s*\/\*\*/, message: "JSDoc block: let names and types explain it", appliesTo: isCodeFile },
  { pattern: /\/\/.*\b(TODO|FIXME)\b/, message: "TODO/FIXME comment: put follow-ups in the PR or an issue", appliesTo: isCodeFile },
  { pattern: /@ts-(ignore|expect-error)/, message: "ts-ignore or ts-expect-error directive: fix the type", appliesTo: isCodeFile },
  {
    pattern: /(\bas|:)\s*any\s*[;,)\]>=|{]|\bany\[\]|[<,]\s*any\s*[>,]/,
    message: "`any` type: use a real type or unknown (or an eslint-disable line above with a reason)",
    appliesTo: isTypeScriptFile,
    waiverOnLineAbove: ANY_WAIVER_WITH_REASON,
  },
  { pattern: /\bconsole\.log\(/, message: "console.log left in app code", appliesTo: isAppSource },
  {
    pattern: /\b(const|let|var)\s+(data|item|info|obj|val|temp|tmp|res|ret|arr|list|flag)\b/,
    message: "vague variable name: name it after what it holds (openTickets, invoiceTotal)",
    appliesTo: isCodeFile,
  },
];

function isCodeFile(path) {
  return CODE_EXTENSIONS.test(path) && CODE_DIRS.some((dir) => path.startsWith(dir));
}

function isTypeScriptFile(path) {
  return /\.(ts|tsx|mts)$/.test(path) && isCodeFile(path);
}

function isAppSource(path) {
  return isCodeFile(path) && (path.startsWith("backend/src/") || path.startsWith("frontend/src/"));
}

function isDashChecked(path) {
  return TEXT_EXTENSIONS.test(path) && !DASH_EXEMPT_FILES.has(path);
}

function findFileProblems(path) {
  const fileName = path.split("/").pop();
  const problems = [];
  if (isCodeFile(path) && !KEBAB_FILE_NAME.test(fileName) && !COMPONENT_FILE_NAME.test(fileName)) {
    problems.push(`${path}: file name must be kebab-case, or PascalCase.tsx for a component`);
  }
  for (const folder of FOLDERS_WITHOUT_LOOSE_FILES) {
    if (path.startsWith(folder) && !path.slice(folder.length).includes("/")) {
      problems.push(`${path}: put it in a feature folder under ${folder}, not loose at the top`);
    }
  }
  return problems;
}

function findLineProblems(path) {
  const rules = LINE_RULES.filter((rule) => rule.appliesTo(path));
  if (rules.length === 0 || !existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n");
  const problems = [];
  lines.forEach((line, index) => {
    for (const rule of rules) {
      const isWaived = rule.waiverOnLineAbove?.test(lines[index - 1] ?? "") ?? false;
      if (rule.pattern.test(line) && !isWaived) problems.push(`${path}:${index + 1}: ${rule.message}`);
    }
  });
  return problems;
}

const trackedFiles = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
const problems = trackedFiles.flatMap((path) => [...findFileProblems(path), ...findLineProblems(path)]);

if (problems.length > 0) {
  console.error(problems.join("\n"));
  console.error(`\n${problems.length} rule problem(s). See docs/code-rules.md.`);
  process.exit(1);
}
console.log(`check-rules: ${trackedFiles.length} files clean.`);
