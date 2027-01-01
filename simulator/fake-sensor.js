import fs from 'node:fs';
import { getConfig } from './env.js';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    }
  }
  return args;
}

function round1(num) {
  return Math.round(num * 10) / 10;
}

function buildReading({ deviceId, scenario, step, totalSteps, timestamp }) {
  const base = {
    deviceId,
    time: timestamp.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    tempC: round1(4.2 + (Math.random() - 0.5) * 0.8),
    buffered: false,
    sensorOk: true,
    onBattery: false,
    doorOpen: false,
    simulated: true,
  };

  switch (scenario) {
    case 'normal':
      return base;

    case 'high': {
      // Climb above 8°C and hold, then cool back down on last 2 steps if totalSteps >= 6
      const shouldRecover = totalSteps >= 6 && step >= totalSteps - 2;
      base.tempC = shouldRecover ? 5.1 : round1(9.5 + step * 0.4);
      return base;
    }

    case 'low': {
      const shouldRecover = totalSteps >= 6 && step >= totalSteps - 2;
      base.tempC = shouldRecover ? 4.4 : round1(0.5 - step * 0.2);
      return base;
    }

    case 'door-open': {
      // Brief spike (door opened) then immediately back to safe temp
      base.doorOpen = step === 1 || step === 2;
      base.tempC = base.doorOpen ? 10.2 : 4.6;
      return base;
    }

    case 'fault': {
      // DS18B20 disconnected sentinel (-127.0) on middle readings
      const faultNow = step >= 1 && step < Math.max(2, totalSteps - 1);
      if (faultNow) {
        base.tempC = -127.0;
        base.sensorOk = false;
      }
      return base;
    }

    case 'power-cut': {
      base.onBattery = step >= 1 && step < Math.max(2, totalSteps - 1);
      base.tempC = base.onBattery ? round1(5.0 + step * 0.3) : 4.5;
      return base;
    }

    case 'backfill': {
      // Older buffered readings (high temp during outage) — must NOT trigger live alert
      base.buffered = true;
      base.tempC = 13.4;
      const past = new Date(timestamp.getTime() - (15 - step) * 60_000);
      base.time = past.toISOString().replace(/\.\d{3}Z$/, 'Z');
      return base;
    }

    default:
      throw new Error(
        `Unknown scenario "${scenario}". Use: normal | high | low | door-open | fault | power-cut | backfill`
      );
  }
}

async function sendToLocalServer(url, reading) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(reading),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Local server returned ${res.status}: ${text}`);
  }
  return JSON.parse(text);
}

async function createAwsPublisher(config) {
  if (!config.iotEndpoint || config.iotEndpoint.includes('YOUR_ENDPOINT')) {
    throw new Error('IOT_ENDPOINT is not configured. Set it in .env after Step 6.');
  }
  for (const [label, filePath] of [
    ['cert', config.iotCertPath],
    ['key', config.iotKeyPath],
    ['ca', config.iotCaPath],
  ]) {
    if (!fs.existsSync(filePath)) {
      throw new Error(`Missing AWS IoT ${label} file: ${filePath}`);
    }
  }

  let mqtt;
  try {
    mqtt = await import('mqtt');
  } catch {
    throw new Error('Package "mqtt" is not installed yet. Run: npm install mqtt (needed in Step 7).');
  }

  const url = `mqtts://${config.iotEndpoint}:8883`;
  const client = mqtt.connect(url, {
    key: fs.readFileSync(config.iotKeyPath),
    cert: fs.readFileSync(config.iotCertPath),
    ca: fs.readFileSync(config.iotCaPath),
    clientId: `cryopulse-sim-${config.deviceId}-${Date.now()}`,
    protocol: 'mqtts',
    rejectUnauthorized: true,
    reconnectPeriod: 5000,
  });

  await new Promise((resolve, reject) => {
    client.once('connect', resolve);
    client.once('error', reject);
  });

  return {
    publish: (topic, reading) =>
      new Promise((resolve, reject) => {
        client.publish(topic, JSON.stringify(reading), { qos: 1 }, (err) =>
          err ? reject(err) : resolve()
        );
      }),
    close: () =>
      new Promise((resolve) => {
        client.end(false, {}, resolve);
      }),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = getConfig();

  const mode = args.mode || 'local'; // local | aws | dry-run
  const deviceId = args.device || config.deviceId;
  const topic = args.topic || `cryopulse/${deviceId}/temp`;
  const scenario = args.scenario || 'normal';
  const intervalSec = Number(args.interval ?? (mode === 'local' ? 2 : config.simIntervalSec));
  const count = Number(args.count ?? 5);
  const localUrl = args.url || `http://localhost:${config.localServerPort}/readings`;

  // Optional accelerated logical clock (--step-minutes 5 jumps timestamps forward 5 min per reading)
  const stepMinutes = Number(args['step-minutes'] ?? 0);
  const startMs = Date.now();

  console.log(`CryoPulse Fake Sensor Simulator`);
  console.log(`  Mode     : ${mode}`);
  console.log(`  Device   : ${deviceId}`);
  console.log(`  Scenario : ${scenario}`);
  console.log(`  Count    : ${count} readings (every ${intervalSec}s)`);
  if (mode === 'aws') console.log(`  Topic    : ${topic} -> ${config.iotEndpoint}`);
  if (mode === 'local') console.log(`  Target   : ${localUrl}`);
  if (stepMinutes > 0) console.log(`  Clock    : +${stepMinutes} simulated min per reading`);
  console.log('');

  let awsPublisher = null;
  if (mode === 'aws') {
    awsPublisher = await createAwsPublisher({ ...config, deviceId });
    console.log('Connected to AWS IoT Core over TLS (8883).\n');
  }

  try {
    for (let i = 0; i < count; i++) {
      const timestamp = new Date(
        stepMinutes > 0 ? startMs + i * stepMinutes * 60_000 : Date.now()
      );
      const reading = buildReading({
        deviceId,
        scenario,
        step: i,
        totalSteps: count,
        timestamp,
      });

      if (mode === 'dry-run') {
        console.log(`[DRY-RUN #${i + 1}] ${JSON.stringify(reading)}`);
      } else if (mode === 'local') {
        const resp = await sendToLocalServer(localUrl, reading);
        console.log(
          `[LOCAL #${i + 1}] ${reading.time} | ${reading.tempC}°C | buffered=${reading.buffered} -> state=${resp.alertState}, alerts=${resp.alertsSent}`
        );
        for (const a of resp.alerts || []) {
          console.log(`    >>> ALERT: ${a.message}`);
        }
      } else if (mode === 'aws') {
        await awsPublisher.publish(topic, reading);
        console.log(`[AWS #${i + 1}] Published to ${topic}: ${JSON.stringify(reading)}`);
      } else {
        throw new Error(`Unknown mode "${mode}". Use: local | aws | dry-run`);
      }

      if (i < count - 1) await sleep(intervalSec * 1000);
    }
  } finally {
    if (awsPublisher) await awsPublisher.close();
  }

  console.log('\nSimulation finished.');
}

main().catch((err) => {
  console.error(`\n[ERROR] ${err.message}`);
  process.exit(1);
});
