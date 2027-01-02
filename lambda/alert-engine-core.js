/**
 * CryoPulse Alert Engine (pure ESM, zero dependencies).
 * Shared between the local mock server (Step 2) and AWS Lambda (Step 5).
 */

export const DEFAULT_DEVICE_CONFIG = {
  minTempC: 2.0,
  maxTempC: 8.0,
  breachDelayMin: 10,
  stillUnsafeMin: 30,
  offlineAfterMin: 5,
  doorOpenAlertMin: 2,
};

/**
 * Returns { valid, reason } for a DS18B20 reading.
 * DS18B20 uses -127.0 for disconnected probe and 85.0 for power-on reset sentinel.
 */
export function inspectReading(reading) {
  if (reading.sensorOk === false) {
    if (reading.tempC === -127) return { valid: false, reason: 'DS18B20 disconnected (-127)' };
    if (reading.tempC === 85) return { valid: false, reason: 'DS18B20 reset sentinel (85)' };
    return { valid: false, reason: 'Probe reported sensorOk=false' };
  }
  if (typeof reading.tempC !== 'number' || Number.isNaN(reading.tempC)) {
    return { valid: false, reason: `Invalid tempC type (${typeof reading.tempC})` };
  }
  if (reading.tempC === -127) return { valid: false, reason: 'DS18B20 disconnected (-127)' };
  if (reading.tempC === 85) return { valid: false, reason: 'DS18B20 reset sentinel (85)' };
  if (reading.tempC < -55 || reading.tempC > 125) {
    return { valid: false, reason: `Out of DS18B20 physical range (${reading.tempC})` };
  }
  return { valid: true, reason: null };
}

export function isValidReading(reading) {
  return inspectReading(reading).valid;
}

function minutesBetween(startIso, endIso) {
  return (Date.parse(endIso) - Date.parse(startIso)) / 60000;
}

const MIN_VALID_EPOCH_MS = Date.parse('2020-01-01T00:00:00Z');

/**
 * Ensures incoming timestamps are valid UTC ISO strings >= 2020-01-01.
 * Prevents unsynced ESP32 NTP clocks ("1970-01-01T00:00:00Z") from
 * corrupting DynamoDB sort keys or triggering false 57-year OFFLINE alerts.
 */
export function normalizeReadingTime(rawTime, receivedAt = new Date().toISOString()) {
  if (typeof rawTime !== 'string' || !rawTime.trim()) {
    return { time: receivedAt, corrected: true };
  }
  const parsed = Date.parse(rawTime);
  if (Number.isNaN(parsed) || parsed < MIN_VALID_EPOCH_MS) {
    return { time: receivedAt, corrected: true };
  }
  return { time: new Date(parsed).toISOString().replace(/\.\d{3}Z$/, 'Z'), corrected: false };
}

function hydrateState(deviceId, prevState) {
  const base = createInitialDeviceState(deviceId);
  if (!prevState) return base;
  return {
    ...base,
    ...prevState,
    deviceId: prevState.deviceId || deviceId,
    minTempC: Number.isFinite(Number(prevState.minTempC)) ? Number(prevState.minTempC) : base.minTempC,
    maxTempC: Number.isFinite(Number(prevState.maxTempC)) ? Number(prevState.maxTempC) : base.maxTempC,
    breachDelayMin: Number.isFinite(Number(prevState.breachDelayMin)) ? Number(prevState.breachDelayMin) : base.breachDelayMin,
    stillUnsafeMin: Number.isFinite(Number(prevState.stillUnsafeMin)) ? Number(prevState.stillUnsafeMin) : base.stillUnsafeMin,
    offlineAfterMin: Number.isFinite(Number(prevState.offlineAfterMin)) ? Number(prevState.offlineAfterMin) : base.offlineAfterMin,
    doorOpenAlertMin: Number.isFinite(Number(prevState.doorOpenAlertMin)) ? Number(prevState.doorOpenAlertMin) : base.doorOpenAlertMin,
    version: Number.isInteger(prevState.version) ? prevState.version : 0,
  };
}

export function createInitialDeviceState(deviceId, overrides = {}) {
  return {
    deviceId,
    minTempC: overrides.minTempC ?? DEFAULT_DEVICE_CONFIG.minTempC,
    maxTempC: overrides.maxTempC ?? DEFAULT_DEVICE_CONFIG.maxTempC,
    breachDelayMin: overrides.breachDelayMin ?? DEFAULT_DEVICE_CONFIG.breachDelayMin,
    stillUnsafeMin: overrides.stillUnsafeMin ?? DEFAULT_DEVICE_CONFIG.stillUnsafeMin,
    offlineAfterMin: overrides.offlineAfterMin ?? DEFAULT_DEVICE_CONFIG.offlineAfterMin,
    doorOpenAlertMin: overrides.doorOpenAlertMin ?? DEFAULT_DEVICE_CONFIG.doorOpenAlertMin,
    lastSeen: null,
    lastServerSeen: null,
    lastTempC: null,
    alertState: 'NORMAL', // NORMAL | HIGH | LOW | SENSOR_FAULT | OFFLINE
    breachType: null, // HIGH | LOW | null
    breachStartTime: null,
    alertSentAt: null,
    stillUnsafeSent: false,
    onBatteryAlertSent: false,
    doorOpenStartTime: null,
    doorOpenAlertSent: false,
    version: 0,
  };
}

/**
 * Process a single incoming temperature reading.
 * Returns { nextState, alerts, savedRecord }.
 *
 * Rules:
 * - Late/buffered readings (buffered: true) are saved to history only and raise NO live alerts.
 * - One alert per incident (no alert spam per reading).
 * - High / Low require staying out of range for breachDelayMin minutes.
 * - Still unsafe escalation fires once after stillUnsafeMin minutes post-initial alert.
 * - Sensor fault alerts immediately when probe reports invalid data.
 * - Recovery sends an all-clear when temperature returns within [minTempC, maxTempC].
 * - Power cut (onBattery: true) sends one alert until mains power returns.
 */
export function evaluateReading(prevState, rawReading, options = {}) {
  const receivedAt = options.receivedAt || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const deviceId = rawReading.deviceId || prevState?.deviceId || 'unknown';
  const state = hydrateState(deviceId, prevState);
  const { time, corrected: timeCorrected } = normalizeReadingTime(rawReading.time, receivedAt);
  const buffered = Boolean(rawReading.buffered);
  const inspection = inspectReading(rawReading);
  const valid = inspection.valid;
  const TTL_90_DAYS_SEC = 90 * 24 * 60 * 60;
  const expiresAt = Math.floor(Date.parse(time) / 1000) + TTL_90_DAYS_SEC;

  const savedRecord = {
    deviceId,
    time,
    receivedAt,
    timeCorrected,
    expiresAt,
    tempC: typeof rawReading.tempC === 'number' ? Number(rawReading.tempC.toFixed(2)) : null,
    buffered,
    sensorOk: valid,
    faultReason: inspection.reason,
    bufferOverflow: Boolean(rawReading.bufferOverflow),
    onBattery: Boolean(rawReading.onBattery),
    doorOpen: Boolean(rawReading.doorOpen),
    simulated: Boolean(rawReading.simulated),
  };

  const alerts = [];

  // Late readings uploaded after an outage: save to history only.
  if (buffered) {
    return { nextState: state, alerts, savedRecord, skippedLiveChecks: true };
  }

  // Out-of-order guard: never let an older live packet rewind lastSeen / lastTempC
  if (state.lastSeen && Date.parse(time) < Date.parse(state.lastSeen)) {
    savedRecord.outOfOrder = true;
    return { nextState: state, alerts, savedRecord, skippedLiveChecks: true };
  }

  const wasOffline = state.alertState === 'OFFLINE';
  state.lastSeen = time;
  state.lastServerSeen = receivedAt;
  state.version += 1;

  // Power cut tracking (optional mains-detect circuit)
  if (savedRecord.onBattery && !state.onBatteryAlertSent) {
    state.onBatteryAlertSent = true;
    alerts.push({
      type: 'POWER_CUT',
      severity: 'WARNING',
      deviceId,
      time,
      message: `[CryoPulse] POWER CUT on ${deviceId}: device switched to battery backup at ${time}.`,
    });
  } else if (!savedRecord.onBattery && state.onBatteryAlertSent) {
    state.onBatteryAlertSent = false;
    alerts.push({
      type: 'POWER_RESTORED',
      severity: 'INFO',
      deviceId,
      time,
      message: `[CryoPulse] POWER RESTORED on ${deviceId}: back on mains power at ${time}.`,
    });
  }

  // Optional magnetic door-switch tracking (alert if left open >= doorOpenAlertMin)
  if (savedRecord.doorOpen) {
    if (!state.doorOpenStartTime) {
      state.doorOpenStartTime = time;
    } else if (!state.doorOpenAlertSent && minutesBetween(state.doorOpenStartTime, time) >= state.doorOpenAlertMin) {
      state.doorOpenAlertSent = true;
      const openMin = minutesBetween(state.doorOpenStartTime, time);
      alerts.push({
        type: 'DOOR_OPEN',
        severity: 'WARNING',
        deviceId,
        time,
        message: `[CryoPulse] DOOR LEFT OPEN on ${deviceId}: open for ${openMin.toFixed(1)} min at ${time}.`,
      });
    }
  } else {
    state.doorOpenStartTime = null;
    if (state.doorOpenAlertSent) {
      state.doorOpenAlertSent = false;
      alerts.push({
        type: 'DOOR_CLOSED',
        severity: 'INFO',
        deviceId,
        time,
        message: `[CryoPulse] DOOR CLOSED on ${deviceId} at ${time}.`,
      });
    }
  }

  // If device came back from OFFLINE, clear OFFLINE state and reset breach timer
  // so reconnecting does not emit both BACK ONLINE and an instant duplicate HIGH/LOW alert.
  if (wasOffline) {
    state.alertState = 'NORMAL';
    state.breachType = null;
    state.breachStartTime = null;
    state.alertSentAt = null;
    state.stillUnsafeSent = false;
    alerts.push({
      type: 'RECOVERY',
      severity: 'INFO',
      deviceId,
      time,
      message: `[CryoPulse] BACK ONLINE: ${deviceId} resumed reporting at ${time}.`,
    });
  }

  // 1) Sensor fault check
  if (!valid) {
    if (state.alertState !== 'SENSOR_FAULT') {
      state.alertState = 'SENSOR_FAULT';
      state.breachType = null;
      state.breachStartTime = null;
      state.alertSentAt = time;
      state.stillUnsafeSent = false;
      alerts.push({
        type: 'SENSOR_FAULT',
        severity: 'CRITICAL',
        deviceId,
        time,
        message: `[CryoPulse] SENSOR FAULT on ${deviceId}: invalid probe reading (${rawReading.tempC}) at ${time}.`,
      });
    }
    return { nextState: state, alerts, savedRecord, skippedLiveChecks: false };
  }

  const tempC = savedRecord.tempC;
  state.lastTempC = tempC;

  // Sensor recovered from fault
  if (state.alertState === 'SENSOR_FAULT') {
    state.alertState = 'NORMAL';
    state.alertSentAt = null;
    state.stillUnsafeSent = false;
    alerts.push({
      type: 'RECOVERY',
      severity: 'INFO',
      deviceId,
      time,
      tempC,
      message: `[CryoPulse] SENSOR RECOVERED on ${deviceId}: valid reading ${tempC}°C at ${time}.`,
    });
  }

  // 2) Range check
  let outOfRangeType = null;
  if (tempC > state.maxTempC) outOfRangeType = 'HIGH';
  else if (tempC < state.minTempC) outOfRangeType = 'LOW';

  if (outOfRangeType) {
    if (state.breachType !== outOfRangeType) {
      // Started a new breach period (or flipped HIGH <-> LOW)
      state.breachType = outOfRangeType;
      state.breachStartTime = time;
      state.stillUnsafeSent = false;
      if (state.alertState === 'HIGH' || state.alertState === 'LOW') {
        state.alertState = 'NORMAL';
        state.alertSentAt = null;
      }
    }

    const elapsedBreachMin = minutesBetween(state.breachStartTime, time);

    if (state.alertState !== outOfRangeType && elapsedBreachMin >= state.breachDelayMin) {
      state.alertState = outOfRangeType;
      state.alertSentAt = time;
      state.stillUnsafeSent = false;
      const label = outOfRangeType === 'HIGH' ? 'HIGH TEMPERATURE' : 'TOO COLD';
      alerts.push({
        type: outOfRangeType,
        severity: 'CRITICAL',
        deviceId,
        time,
        tempC,
        message: `[CryoPulse] ${label} on ${deviceId}: ${tempC}°C (limit ${state.minTempC}–${state.maxTempC}°C) for ${elapsedBreachMin.toFixed(1)} min.`,
      });
    } else if (
      state.alertState === outOfRangeType &&
      !state.stillUnsafeSent &&
      state.alertSentAt &&
      minutesBetween(state.alertSentAt, time) >= state.stillUnsafeMin
    ) {
      state.stillUnsafeSent = true;
      const totalSinceAlert = minutesBetween(state.alertSentAt, time);
      alerts.push({
        type: 'STILL_UNSAFE',
        severity: 'CRITICAL',
        deviceId,
        time,
        tempC,
        message: `[CryoPulse] STILL UNSAFE on ${deviceId}: still ${tempC}°C (${outOfRangeType}) ${totalSinceAlert.toFixed(1)} min after first alert.`,
      });
    }
  } else {
    // Reading is back inside safe limits
    const hadTempAlert = state.alertState === 'HIGH' || state.alertState === 'LOW';
    state.breachType = null;
    state.breachStartTime = null;
    if (hadTempAlert) {
      state.alertState = 'NORMAL';
      state.alertSentAt = null;
      state.stillUnsafeSent = false;
      alerts.push({
        type: 'RECOVERY',
        severity: 'INFO',
        deviceId,
        time,
        tempC,
        message: `[CryoPulse] ALL CLEAR on ${deviceId}: temperature back to ${tempC}°C (within ${state.minTempC}–${state.maxTempC}°C).`,
      });
    }
  }

  return { nextState: state, alerts, savedRecord, skippedLiveChecks: false };
}

/**
 * Scheduled offline check (mirrors EventBridge every-1-min Lambda).
 */
export function evaluateOffline(prevState, nowIso = new Date().toISOString(), options = {}) {
  const referenceTime = options.useServerTime
    ? (prevState?.lastServerSeen || prevState?.lastSeen)
    : prevState?.lastSeen;

  if (!prevState || !referenceTime) {
    return { nextState: prevState, alert: null };
  }

  const state = hydrateState(prevState.deviceId || 'unknown', prevState);
  const silentMin = minutesBetween(referenceTime, nowIso);

  if (silentMin >= state.offlineAfterMin && state.alertState !== 'OFFLINE') {
    state.alertState = 'OFFLINE';
    state.alertSentAt = nowIso;
    state.stillUnsafeSent = false;
    state.version += 1;
    return {
      nextState: state,
      alert: {
        type: 'OFFLINE',
        severity: 'CRITICAL',
        deviceId: state.deviceId,
        time: nowIso,
        silentMin: Number(silentMin.toFixed(1)),
        message: `[CryoPulse] DEVICE OFFLINE: ${state.deviceId} has not reported for ${silentMin.toFixed(1)} min (last seen ${referenceTime}).`,
      },
    };
  }

  return { nextState: state, alert: null };
}
