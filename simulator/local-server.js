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
const dataDir = path.resolve(process.cwd(), 'simulator', 'data');
const stateFile = path.join(dataDir, 'state.json');
const apiToken = process.env.LOCAL_API_TOKEN || '';

// Persistent local mock of DynamoDB tables + SNS log
const readings = []; // CryoPulseReadings
const devices = new Map(); // CryoPulseDevices
const alertsLog = []; // Simulated SNS emails / Telegram alerts

function loadState() {
  if (!fs.existsSync(stateFile)) return;
  try {
    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (Array.isArray(saved.readings)) readings.push(...saved.readings.slice(-2000));
    if (Array.isArray(saved.alerts)) alertsLog.push(...saved.alerts.slice(-500));
    if (Array.isArray(saved.devices)) {
      for (const d of saved.devices) {
        if (d?.deviceId) devices.set(d.deviceId, d);
      }
    }
    console.log(`[PERSIST] Loaded ${readings.length} readings, ${devices.size} device(s), ${alertsLog.length} alert(s).`);
  } catch (err) {
    console.warn(`[PERSIST] Could not load state.json: ${err.message}`);
  }
}

let saveInFlight = false;
let saveQueued = false;

function saveState() {
  if (saveInFlight) {
    saveQueued = true;
    return;
  }
  saveInFlight = true;
  const payload = JSON.stringify({
    devices: [...devices.values()],
    readings: readings.slice(-2000),
    alerts: alertsLog.slice(-500),
  });
  fs.mkdir(dataDir, { recursive: true }, (dirErr) => {
    if (dirErr) {
      saveInFlight = false;
      console.warn(`[PERSIST] Could not create data dir: ${dirErr.message}`);
      return;
    }
    fs.writeFile(stateFile, payload, (err) => {
      saveInFlight = false;
      if (err) console.warn(`[PERSIST] Could not save state.json: ${err.message}`);
      if (saveQueued) {
        saveQueued = false;
        saveState();
      }
    });
  });
}

function isAuthorized(req) {
  if (!apiToken) return true;
  return req.headers['x-api-key'] === apiToken;
}

loadState();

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
      if (!isAuthorized(req)) {
        sendJson(res, 401, { error: 'Unauthorized: missing or invalid x-api-key' });
        return;
      }
      readings.length = 0;
      alertsLog.length = 0;
      devices.clear();
      saveState();
      console.log('[RESET] Cleared all readings, devices, and alerts.');
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/device-config') {
      if (!isAuthorized(req)) {
        sendJson(res, 401, { error: 'Unauthorized: missing or invalid x-api-key' });
        return;
      }
      const body = await readJsonBody(req);
      const deviceId = body.deviceId || 'shop01';
      const minTempC = Number(body.minTempC);
      const maxTempC = Number(body.maxTempC);
      if (
        !Number.isFinite(minTempC) ||
        !Number.isFinite(maxTempC) ||
        minTempC < -55 ||
        maxTempC > 125 ||
        minTempC >= maxTempC
      ) {
        sendJson(res, 400, { error: 'Valid minTempC < maxTempC within DS18B20 range (-55 to 125°C) required' });
        return;
      }
      const prev =
        devices.get(deviceId) ||
        createInitialDeviceState(deviceId, {
          minTempC: config.minTempC,
          maxTempC: config.maxTempC,
          breachDelayMin: config.breachDelayMin,
          stillUnsafeMin: config.stillUnsafeMin,
          offlineAfterMin: config.offlineAfterMin,
        });
      const updated = {
        ...prev,
        minTempC,
        maxTempC,
        productLabel: body.productLabel || prev.productLabel || 'Vaccines',
        version: (Number.isInteger(prev.version) ? prev.version : 0) + 1,
      };
      devices.set(deviceId, updated);
      saveState();
      sendJson(res, 200, { ok: true, device: updated });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/readings') {
      if (!isAuthorized(req)) {
        sendJson(res, 401, { error: 'Unauthorized: missing or invalid x-api-key' });
        return;
      }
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
      saveState();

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
      if (!isAuthorized(req)) {
        sendJson(res, 401, { error: 'Unauthorized: missing or invalid x-api-key' });
        return;
      }
      const body = await readJsonBody(req);
      const raised = await runOfflineSweep(body.now || new Date().toISOString());
      if (raised.length > 0) saveState();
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
