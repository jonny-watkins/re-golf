// Sends one made-up fault to the error monitoring service, to prove the monitoring address works
// and that the owner gets the alert email. Uses ERROR_MONITOR_DSN from .env (or the environment).
//   npm run test:error-monitor
// Changes no data. The report says it is a test; mark it "Resolved" in the service afterwards.
import dotenv from 'dotenv';
import { existsSync, readFileSync } from 'node:fs';
import {
  flushErrorReports,
  readErrorMonitorSettings,
  reportError,
  startErrorMonitor,
} from '../server/error-monitor.js';

const env = existsSync('.env') ? (dotenv.parse(readFileSync('.env')) as NodeJS.ProcessEnv) : process.env;
const settings = readErrorMonitorSettings(env);
if (!settings) throw new Error('Set ERROR_MONITOR_DSN in .env first: the DSN address from the Sentry project.');

let status = 0;
startErrorMonitor({
  ...settings,
  site: 'test-report',
  send: async (url, init) => {
    const response = await fetch(url, init);
    status = response.status;
    return response;
  },
});
reportError('Test report from Relofted', new Error('This is a test. Error monitoring is working.'));
await flushErrorReports();
if (status !== 200) throw new Error(`The monitoring service did not accept the report (answer: ${status || 'none'}).`);
console.log('PASS: the monitoring service accepted the test report. Check that its alert email arrives.');
