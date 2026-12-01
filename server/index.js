// LuckySpin server entry point: one Node process serving the Next.js UI,
// the JSON API (/api), the WebSocket hub (/ws) and the round scheduler.
import next from 'next';
import { ROOT_DIR, loadConfig } from './config.js';
import { createBackend } from './app.js';
import { createLogger } from './lib/logger.js';

process.env.NEXT_TELEMETRY_DISABLED ??= '1';
const log = createLogger('server');
const config = loadConfig();

const nextApp = next({ dev: config.dev, dir: ROOT_DIR, hostname: 'localhost', port: config.port });
await nextApp.prepare();
const nextHandler = nextApp.getRequestHandler();
const nextUpgrade = typeof nextApp.getUpgradeHandler === 'function' ? nextApp.getUpgradeHandler() : null;

const backend = await createBackend(config, { nextHandler, nextUpgrade });

backend.server.listen(config.port, config.host, () => {
  log.info(`LuckySpin ready on http://localhost:${config.port} (${config.dev ? 'development' : 'production'})`);
  log.info('Points-only simulation: no real money, deposits, withdrawals or redeemable rewards.');
});

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`${signal} received, shutting down`);
    const force = setTimeout(() => process.exit(1), 8_000);
    force.unref();
    try {
      await backend.close();
      await nextApp.close?.();
    } catch (err) {
      log.error(`shutdown error: ${err.message}`);
    }
    process.exit(0);
  });
}
