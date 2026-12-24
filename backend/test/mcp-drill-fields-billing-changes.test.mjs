// Changing billing records, field by field; the parts run side by side.
import { drillFields } from "./support/mcp-drill-fields.mjs";

drillFields(["billing"], (action) => action.kind !== "create");
