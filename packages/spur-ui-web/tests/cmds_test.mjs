// Self-contained Node tests for packages/spur-ui-web/{cmds,cmds_files,cmds_ux,cmds_shortcuts,cmds_realtime,islands,app}.mjs (zero npm deps).
// Run: node packages/spur-ui-web/tests/cmds_test.mjs
import { cases as appCases } from "./app_cases.mjs";
import { cases as appDomCases } from "./app_dom_cases.mjs";
import { cases as cmdCases } from "./cmds_cases.mjs";
import { cases as cmdCases2 } from "./cmds_cases2.mjs";
import { cases as fileCases } from "./cmds_cases_files.mjs";
import { cases as islandCases } from "./islands_cases.mjs";
import { cases as cmdAudit } from "./cmds_cases_audit.mjs";
import { cases as chunkAudit } from "./chunks_cases_audit.mjs";
import { cases as appAudit } from "./app_cases_audit.mjs";
import { cases as appState } from "./app_cases_state.mjs";
import { cases as appViewport } from "./app_cases_viewport.mjs";
import { cases as uxCases } from "./cmds_cases_ux.mjs";
import { cases as keyCases } from "./cmds_cases_keys.mjs";
import { cases as rtCases } from "./cmds_cases_rt.mjs";
import { cases as lowCases } from "./cmds_cases_low.mjs";
import { cases as themeCases } from "./cmds_cases_theme.mjs";

const all = [...cmdCases, ...cmdCases2, ...fileCases, ...islandCases, ...appCases, ...appDomCases, ...cmdAudit, ...chunkAudit, ...appAudit,
  ...appState, ...appViewport, ...uxCases, ...keyCases, ...rtCases, ...lowCases, ...themeCases];
let failed = 0;
for (const { name, fn } of all) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`not ok - ${name}\n  ${err?.stack ?? err}`);
  }
}
console.log(`\n${all.length - failed}/${all.length} passed`);
if (failed) process.exitCode = 1;
