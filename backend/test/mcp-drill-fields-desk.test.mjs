// The rest of the field drills, whatever modules there are; the parts run side by side.
import { WRITE_MODULES } from "../src/services/mcp/write-catalog.ts";
import { drillFields } from "./support/mcp-drill-fields.mjs";

const ELSEWHERE = ["billing", "meetings", "meeting_rooms"];
drillFields(WRITE_MODULES.filter((module) => !ELSEWHERE.includes(module)));
