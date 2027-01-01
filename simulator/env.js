import fs from 'node:fs';
import path from 'node:path';

/**
 * Lightweight .env loader (no external dependencies).
 * Existing process.env values always take precedence.
 */
export function loadEnvFile(envPath = path.resolve(process.cwd(), '.env')) {
  if (!fs.existsSync(envPath)) return false;

  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;

    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
  return true;
}

export function getConfig() {
  loadEnvFile();
  return {
    awsRegion: process.env.AWS_REGION || 'ap-south-1',
    deviceId: process.env.DEVICE_ID || 'shop01',
    iotTopic: process.env.IOT_TOPIC || `cryopulse/${process.env.DEVICE_ID || 'shop01'}/temp`,
    iotEndpoint: process.env.IOT_ENDPOINT || '',
    iotCertPath: process.env.IOT_CERT_PATH || './certs/device-certificate.pem.crt',
    iotKeyPath: process.env.IOT_KEY_PATH || './certs/private.pem.key',
    iotCaPath: process.env.IOT_CA_PATH || './certs/AmazonRootCA1.pem',
    minTempC: Number(process.env.TEMP_MIN_C ?? 2.0),
    maxTempC: Number(process.env.TEMP_MAX_C ?? 8.0),
    breachDelayMin: Number(process.env.TEMP_BREACH_MINUTES ?? 10),
    stillUnsafeMin: Number(process.env.STILL_UNSAFE_MINUTES ?? 30),
    offlineAfterMin: Number(process.env.OFFLINE_MINUTES ?? 5),
    localServerPort: Number(process.env.LOCAL_SERVER_PORT ?? 3001),
    simIntervalSec: Number(process.env.SIM_INTERVAL_SECONDS ?? 60),
  };
}
