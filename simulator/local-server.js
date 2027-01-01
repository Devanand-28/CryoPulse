import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  createInitialDeviceState,
  evaluateOffline,
  evaluateReading,
} from './alert-engine.js';
import { getConfig } from './env.js';
import { dispatchAlert } from './notifiers.js';

const config = getConfig();
const port = config.localServerPort;
const dashboardPath = path.resolve(process.cwd(), 'dashboard', 'index.html');

// In-memory mock of DynamoDB tables + SNS log
const readings = []; // CryoPulseReadings
const devices = new Map(); // CryoPulseDevices
const alertsLog = []; // Simulated SNS emails / Telegram alerts

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data, null, 2));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) reject(new Error('Payload too large'));
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(new Error(`Invalid JSON: ${err.message}`));
      }
    });
    req.on('error', reject);
  });
}

async function emitAlerts(alerts) {
  for (const alert of alerts) {
    alertsLog.push(alert);
    await dispatchAlert(alert);
  }
}

async function runOfflineSweep(nowIso = new Date().toISOString()) {
  const raised = [];
  for (const [id, state] of devices.entries()) {
    const { nextState, alert } = evaluateOffline(state, nowIso);
    devices.set(id, nextState);
    if (alert) raised.push(alert);
  }
  await emitAlerts(raised);
  return raised;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${port}`);

  try {
    if (req.method === 'GET' && url.pathname === '/') {
      if (fs.existsSync(dashboardPath)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(fs.readFileSync(dashboardPath, 'utf8'));
      } else {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('CryoPulse server running (dashboard/index.html not found).');
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/summary') {
      sendJson(res, 200, {
        config: {
          minTempC: config.minTempC,
          maxTempC: config.maxTempC,
          breachDelayMin: config.breachDelayMin,
          stillUnsafeMin: config.stillUnsafeMin,
          offlineAfterMin: config.offlineAfterMin,
        },
        notifiers: {
          telegram: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
          webhook: Boolean(process.env.ALERT_WEBHOOK_URL),
        },
        devices: [...devices.values()],
        readings,
        alerts: alertsLog,
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/reset') {
      readings.length = 0;
      alertsLog.length = 0;
      devices.clear();
      console.log('[RESET] Cleared all in-memory readings, devices, and alerts.');
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/readings') {
      const payload = await readJsonBody(req);
      if (!payload.deviceId) {
        sendJson(res, 400, { error: 'deviceId is required' });
        return;
      }

      const prevState =
        devices.get(payload.deviceId) ||
        createInitialDeviceState(payload.deviceId, {
          minTempC: config.minTempC,
          maxTempC: config.maxTempC,
          breachDelayMin: config.breachDelayMin,
          stillUnsafeMin: config.stillUnsafeMin,
          offlineAfterMin: config.offlineAfterMin,
        });

      const result = evaluateReading(prevState, payload);
      devices.set(payload.deviceId, result.nextState);
      readings.push(result.savedRecord);

      console.log(
        `[INGEST] ${result.savedRecord.deviceId} | ${result.savedRecord.time} | ` +
          `${result.savedRecord.tempC ?? 'NULL'}°C | buffered=${result.savedRecord.buffered} | ` +
          `state=${result.nextState.alertState}`
      );

      await emitAlerts(result.alerts);

      sendJson(res, 200, {
        ok: true,
        savedRecord: result.savedRecord,
        alertState: result.nextState.alertState,
        alertsSent: result.alerts.length,
        alerts: result.alerts,
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/check-offline') {
      const body = await readJsonBody(req);
      const raised = await runOfflineSweep(body.now || new Date().toISOString());
      sendJson(res, 200, { ok: true, alertsSent: raised.length, alerts: raised });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/readings') {
      const deviceId = url.searchParams.get('deviceId');
      const filtered = deviceId ? readings.filter((r) => r.deviceId === deviceId) : readings;
      sendJson(res, 200, { count: filtered.length, items: filtered });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/devices') {
      sendJson(res, 200, { count: devices.size, items: [...devices.values()] });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/alerts') {
      sendJson(res, 200, { count: alertsLog.length, items: alertsLog });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

// Mirror EventBridge 1-min sweep (every 15s locally for fast testing)
const sweepTimer = setInterval(() => {
  runOfflineSweep().catch((err) => console.error('[SWEEP ERROR]', err.message));
}, 15_000);
sweepTimer.unref();

server.listen(port, () => {
  const tgOn = Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
  console.log(`CryoPulse dashboard & local server: http://localhost:${port}`);
  console.log(`  Thresholds : ${config.minTempC}°C to ${config.maxTempC}°C`);
  console.log(`  Delays     : breach=${config.breachDelayMin}m | stillUnsafe=${config.stillUnsafeMin}m | offline=${config.offlineAfterMin}m`);
  console.log(`  Notifiers  : console=ON | telegram=${tgOn ? 'ON' : 'OFF (optional, set in .env)'}`);
});
