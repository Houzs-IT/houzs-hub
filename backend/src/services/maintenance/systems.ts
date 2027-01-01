// The systems the switch knows, and which close together. Codes are the hub's own, a test copy's ends in -TEST.
export type MaintenanceSystem = {
  code: string;
  name: string;
  isTest: boolean;
  // Each server of the system that answers GET /api/system-upgrade for itself. All of them must agree.
  statusUrls: string[];
  // Each address that says whether the system's database answers, open during maintenance too.
  databaseUrls: string[];
  // Has no switch and no status address of its own: what this system answers counts for it too.
  follows: string | null;
  // Shares this system's database: closes with it, and opens only after it has confirmed that it is open.
  sharesDatabaseWith: string | null;
  affects: string;
};

type LiveSystem = Omit<MaintenanceSystem, "isTest">;

const LIVE_SYSTEMS: LiveSystem[] = [
  {
    code: "HC",
    name: "Houzs ERP",
    statusUrls: ["https://autocount-sync-api.houzs-erp.workers.dev/api/system-upgrade"],
    databaseUrls: ["https://autocount-sync-api.houzs-erp.workers.dev/health/db"],
    follows: null,
    sharesDatabaseWith: null,
    affects: "Drivers cannot open or finish deliveries, and the 2990 POS cannot take orders. Houzs Connect closes too, because it uses the same database.",
  },
  { code: "2990", name: "2990 POS", statusUrls: [], databaseUrls: [], follows: "HC", sharesDatabaseWith: null, affects: "" },
  { code: "CONNECT", name: "Houzs Connect", statusUrls: ["https://chat.houzscentury.com/api/system-upgrade"], databaseUrls: ["https://chat.houzscentury.com/api/health/db"], follows: null, sharesDatabaseWith: "HC", affects: "Hookka and The Conts staff who use Connect are stopped too." },
  { code: "HK", name: "Hookka ERP", statusUrls: ["https://erp.hookka.com/api/system-upgrade"], databaseUrls: ["https://erp.hookka.com/api/pg-ping"], follows: null, sharesDatabaseWith: null, affects: "Worker phones in the factory stop too." },
  {
    code: "CONTS",
    name: "The Conts",
    statusUrls: ["https://erp.theconts.com/api/system-upgrade", "https://conts-scm-engine.conts-erp.workers.dev/api/system-upgrade"],
    databaseUrls: ["https://erp.theconts.com/api/health/db", "https://conts-scm-engine.conts-erp.workers.dev/health/db"],
    follows: null,
    sharesDatabaseWith: null,
    affects: "Unit owners and field staff see the notice too.",
  },
  { code: "HR", name: "Houzs HR", statusUrls: ["https://api.hrms.houzscentury.com/api/system-upgrade"], databaseUrls: ["https://api.hrms.houzscentury.com/health/db"], follows: null, sharesDatabaseWith: null, affects: "Staff can still clock in and out in MyHouzs. Everything else waits." },
  {
    code: "CARRES",
    name: "Carres",
    statusUrls: ["https://api.carresofficial.com/api/system-upgrade", "https://carres-scm-engine.wwch.workers.dev/api/system-upgrade"],
    databaseUrls: ["https://api.carresofficial.com/health/db", "https://carres-scm-engine.wwch.workers.dev/health/db"],
    follows: null,
    sharesDatabaseWith: null,
    affects: "The Carres POS stops too. Dealers, suppliers and customers see the notice.",
  },
];

type TestAddresses = Pick<MaintenanceSystem, "statusUrls" | "databaseUrls">;
const TEST_ADDRESSES: Record<string, TestAddresses> = {
  HC: { statusUrls: ["https://autocount-sync-api-staging.houzs-erp.workers.dev/api/system-upgrade"], databaseUrls: ["https://autocount-sync-api-staging.houzs-erp.workers.dev/health/db"] },
  CONNECT: { statusUrls: ["https://houzs-connect-staging.houzs-erp.workers.dev/api/system-upgrade"], databaseUrls: ["https://houzs-connect-staging.houzs-erp.workers.dev/api/health/db"] },
  HK: { statusUrls: ["https://staging.hookka-erp-testing.pages.dev/api/system-upgrade"], databaseUrls: ["https://staging.hookka-erp-testing.pages.dev/api/pg-ping"] },
  CONTS: {
    statusUrls: ["https://staging-preview.theconts-os.pages.dev/api/system-upgrade", "https://conts-scm-engine-staging.conts-erp.workers.dev/api/system-upgrade"],
    databaseUrls: ["https://staging-preview.theconts-os.pages.dev/api/health/db", "https://conts-scm-engine-staging.conts-erp.workers.dev/health/db"],
  },
};

const testCodeOf = (code: string) => `${code}-TEST`;
const toTestCopy = (system: LiveSystem): MaintenanceSystem => ({
  ...system,
  code: testCodeOf(system.code),
  name: `${system.name} test copy`,
  isTest: true,
  ...(TEST_ADDRESSES[system.code] ?? { statusUrls: [], databaseUrls: [] }),
  follows: system.follows && testCodeOf(system.follows),
  sharesDatabaseWith: system.sharesDatabaseWith && testCodeOf(system.sharesDatabaseWith),
  affects: "Only the test copy. Staff do not notice.",
});

export const MAINTENANCE_SYSTEMS: MaintenanceSystem[] = [...LIVE_SYSTEMS.map((system) => ({ ...system, isTest: false })), ...LIVE_SYSTEMS.map(toTestCopy)];

const systemByCode = new Map(MAINTENANCE_SYSTEMS.map((system) => [system.code, system]));
export const findSystem = (code: string): MaintenanceSystem | undefined => systemByCode.get(code);
export const nameSystem = (code: string): string => systemByCode.get(code)?.name ?? code;

// Everything one press on this system closes.
export const listCoveredCodes = (code: string): string[] =>
  MAINTENANCE_SYSTEMS.filter((system) => system.code === code || system.follows === code || system.sharesDatabaseWith === code).map((system) => system.code);

// Health rows that belong to a switch of another name.
const HEALTH_CODES: Record<string, string[]> = { CARRES: ["CARRES", "CPOS"] };
export const listHealthCodes = (code: string): string[] => HEALTH_CODES[code] ?? [code];
