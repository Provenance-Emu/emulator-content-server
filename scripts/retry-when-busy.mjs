import { spawnSync } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';

// `hdiutil create` sometimes fails with "Resource busy" on a hosted Mac runner,
// and the same job succeeds when run again. Retry only that failure, after a
// pause; any other failure is real.
export async function runRetryingWhenBusy(
  command,
  args,
  { attempts = 4, delays = [5_000, 15_000, 30_000], sleep = setTimeout, log = console.error } = {},
) {
  for (let attempt = 1; ; attempt += 1) {
    const result = spawnSync(command, args, {
      stdio: ['inherit', 'inherit', 'pipe'],
      encoding: 'utf8',
    });
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error) throw result.error;
    if (result.status === 0) return;
    const message = result.stderr.trim() || `${command} exited with status ${result.status}`;
    if (!/Resource busy/.test(result.stderr) || attempt >= attempts) throw new Error(message);
    const wait = delays[Math.min(attempt - 1, delays.length - 1)];
    log(
      `${command} ${args[0]} was busy; trying again in ${wait / 1000} seconds (${attempt} of ${attempts}).`,
    );
    await sleep(wait);
  }
}
