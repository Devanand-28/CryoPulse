import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  createInitialDeviceState,
  evaluateOffline,
  evaluateReading,
} from './alert-engine.js';

function atMin(baseMs, min) {
  return new Date(baseMs + min * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function run() {
  const baseMs = Date.parse('2027-01-10T02:00:00Z');
  const results = [];

  function test(name, fn) {
    fn();
    results.push(name);
    console.log(`  PASS  ${name}`);
  }

  console.log('Running CryoPulse alert-engine scenario tests...\n');

  test('1. Normal readings (2-8°C) produce zero alerts', () => {
    let state = createInitialDeviceState('shop01');
    for (let m = 0; m < 15; m++) {
      const res = evaluateReading(state, { deviceId: 'shop01', time: atMin(baseMs, m), tempC: 4.5, simulated: true });
      assert.equal(res.alerts.length, 0);
      state = res.nextState;
    }
    assert.equal(state.alertState, 'NORMAL');
  });

  test('2. Brief door opening (3 min > 8°C) does NOT trigger alert', () => {
    let state = createInitialDeviceState('shop01');
    const temps = [4.5, 10.5, 11.0, 9.8, 5.0];
    temps.forEach((tempC, m) => {
      const res = evaluateReading(state, { deviceId: 'shop01', time: atMin(baseMs, m), tempC, simulated: true });
      assert.equal(res.alerts.length, 0);
      state = res.nextState;
    });
    assert.equal(state.alertState, 'NORMAL');
  });

  test('3. Sustained high temp: 1 alert at 10m, 1 STILL_UNSAFE at 40m, 1 RECOVERY when cooled', () => {
    let state = createInitialDeviceState('shop01');
    const allAlerts = [];
    for (let m = 0; m <= 45; m++) {
      const tempC = m <= 42 ? 11.2 : 5.2;
      const res = evaluateReading(state, { deviceId: 'shop01', time: atMin(baseMs, m), tempC, simulated: true });
      allAlerts.push(...res.alerts);
      state = res.nextState;
    }
    assert.deepEqual(
      allAlerts.map((a) => a.type),
      ['HIGH', 'STILL_UNSAFE', 'RECOVERY']
    );
    assert.equal(state.alertState, 'NORMAL');
  });

  test('4. Sustained too cold (< 2°C for 10 min) sends one LOW alert + recovery', () => {
    let state = createInitialDeviceState('shop01');
    const allAlerts = [];
    for (let m = 0; m <= 15; m++) {
      const tempC = m <= 12 ? 0.3 : 3.8;
      const res = evaluateReading(state, { deviceId: 'shop01', time: atMin(baseMs, m), tempC, simulated: true });
      allAlerts.push(...res.alerts);
      state = res.nextState;
    }
    assert.deepEqual(
      allAlerts.map((a) => a.type),
      ['LOW', 'RECOVERY']
    );
  });

  test('5. Device silent for 5 min raises OFFLINE once, then RECOVERY on reconnect', () => {
    let state = createInitialDeviceState('shop01');
    state = evaluateReading(state, { deviceId: 'shop01', time: atMin(baseMs, 0), tempC: 4.5, simulated: true }).nextState;

    const noAlert = evaluateOffline(state, atMin(baseMs, 4));
    assert.equal(noAlert.alert, null);

    const off1 = evaluateOffline(noAlert.nextState, atMin(baseMs, 5));
    assert.equal(off1.alert?.type, 'OFFLINE');

    // Repeating check must not duplicate alert
    const off2 = evaluateOffline(off1.nextState, atMin(baseMs, 7));
    assert.equal(off2.alert, null);

    const back = evaluateReading(off2.nextState, { deviceId: 'shop01', time: atMin(baseMs, 8), tempC: 4.9, simulated: true });
    assert.deepEqual(back.alerts.map((a) => a.type), ['RECOVERY']);
    assert.equal(back.nextState.alertState, 'NORMAL');
  });

  test('6. Buffered/late readings after Wi-Fi outage save to history, NO live alert', () => {
    let state = createInitialDeviceState('shop01');
    state = evaluateReading(state, { deviceId: 'shop01', time: atMin(baseMs, 0), tempC: 4.5, simulated: true }).nextState;
    const beforeLastSeen = state.lastSeen;

    for (let m = 1; m <= 15; m++) {
      const res = evaluateReading(state, {
        deviceId: 'shop01',
        time: atMin(baseMs, m),
        tempC: 14.0,
        buffered: true,
        simulated: true,
      });
      assert.equal(res.alerts.length, 0);
      assert.equal(res.savedRecord.buffered, true);
      state = res.nextState;
    }
    assert.equal(state.lastSeen, beforeLastSeen);
    assert.equal(state.alertState, 'NORMAL');
  });

  test('7. Sensor fault (-127.0 sentinel) alerts once and recovers on valid reading', () => {
    let state = createInitialDeviceState('shop01');
    const a1 = evaluateReading(state, { deviceId: 'shop01', time: atMin(baseMs, 0), tempC: -127.0, sensorOk: false, simulated: true });
    const a2 = evaluateReading(a1.nextState, { deviceId: 'shop01', time: atMin(baseMs, 1), tempC: -127.0, sensorOk: false, simulated: true });
    const a3 = evaluateReading(a2.nextState, { deviceId: 'shop01', time: atMin(baseMs, 2), tempC: 5.0, sensorOk: true, simulated: true });
    assert.deepEqual(a1.alerts.map((a) => a.type), ['SENSOR_FAULT']);
    assert.equal(a2.alerts.length, 0);
    assert.deepEqual(a3.alerts.map((a) => a.type), ['RECOVERY']);
  });

  test('8. Power cut flag sends POWER_CUT once and POWER_RESTORED when mains return', () => {
    let state = createInitialDeviceState('shop01');
    const p1 = evaluateReading(state, { deviceId: 'shop01', time: atMin(baseMs, 0), tempC: 5.0, onBattery: true, simulated: true });
    const p2 = evaluateReading(p1.nextState, { deviceId: 'shop01', time: atMin(baseMs, 1), tempC: 5.2, onBattery: true, simulated: true });
    const p3 = evaluateReading(p2.nextState, { deviceId: 'shop01', time: atMin(baseMs, 2), tempC: 5.1, onBattery: false, simulated: true });
    assert.deepEqual(p1.alerts.map((a) => a.type), ['POWER_CUT']);
    assert.equal(p2.alerts.length, 0);
    assert.deepEqual(p3.alerts.map((a) => a.type), ['POWER_RESTORED']);
  });

  test('9. Partial device row missing maxTempC/minTempC still applies defaults and alerts', () => {
    const partialState = { deviceId: 'shop01' };
    const r1 = evaluateReading(partialState, { deviceId: 'shop01', time: atMin(baseMs, 0), tempC: 11.0 });
    const r2 = evaluateReading(r1.nextState, { deviceId: 'shop01', time: atMin(baseMs, 11), tempC: 11.5 });
    assert.equal(r1.alerts.length, 0);
    assert.deepEqual(r2.alerts.map((a) => a.type), ['HIGH']);
  });

  test('10. Unsynced ESP32 1970 timestamp is replaced by server receivedAt', () => {
    const receivedAt = atMin(baseMs, 0);
    const res = evaluateReading(createInitialDeviceState('shop01'), {
      deviceId: 'shop01',
      time: '1970-01-01T00:00:00Z',
      tempC: 4.5,
    }, { receivedAt });
    assert.equal(res.savedRecord.time, receivedAt);
    assert.equal(res.savedRecord.timeCorrected, true);
    assert.equal(res.nextState.lastSeen, receivedAt);
    assert.equal(evaluateOffline(res.nextState, atMin(baseMs, 2)).alert, null);
  });

  test('11. Reconnecting from OFFLINE while still warm does NOT fire duplicate HIGH immediately', () => {
    let state = createInitialDeviceState('shop01');
    state = evaluateReading(state, { deviceId: 'shop01', time: atMin(baseMs, 0), tempC: 12.0 }).nextState;
    state = evaluateReading(state, { deviceId: 'shop01', time: atMin(baseMs, 10), tempC: 12.2 }).nextState;
    assert.equal(state.alertState, 'HIGH');

    const off = evaluateOffline(state, atMin(baseMs, 16));
    assert.equal(off.alert?.type, 'OFFLINE');

    const reconnect = evaluateReading(off.nextState, { deviceId: 'shop01', time: atMin(baseMs, 17), tempC: 12.5 });
    assert.deepEqual(reconnect.alerts.map((a) => a.type), ['RECOVERY']);
    assert.equal(reconnect.nextState.breachStartTime, atMin(baseMs, 17));
  });

  test('12. lambda/alert-engine-core.js stays byte-for-byte synced with simulator/alert-engine.js', () => {
    const simSrc = fs.readFileSync('simulator/alert-engine.js', 'utf8');
    const lamSrc = fs.readFileSync('lambda/alert-engine-core.js', 'utf8');
    assert.equal(lamSrc, simSrc, 'Re-copy simulator/alert-engine.js to lambda/alert-engine-core.js!');
  });

  test('13. evaluateOffline with useServerTime ignores drifted ESP32 clock', () => {
    const state = {
      ...createInitialDeviceState('shop01'),
      lastSeen: atMin(baseMs, 60), // device clock claims 60m in future
      lastServerSeen: atMin(baseMs, 0), // server actually received it at minute 0
    };
    assert.equal(evaluateOffline(state, atMin(baseMs, 6)).alert, null); // device clock
    assert.equal(evaluateOffline(state, atMin(baseMs, 6), { useServerTime: true }).alert?.type, 'OFFLINE');
  });

  test('14. faultReason distinguishes malformed tempC string from dead DS18B20 probe', () => {
    const strRes = evaluateReading(createInitialDeviceState('shop01'), {
      deviceId: 'shop01',
      time: atMin(baseMs, 0),
      tempC: '6.4',
    });
    assert.equal(strRes.savedRecord.sensorOk, false);
    assert.match(strRes.savedRecord.faultReason, /string/);

    const deadRes = evaluateReading(createInitialDeviceState('shop01'), {
      deviceId: 'shop01',
      time: atMin(baseMs, 1),
      tempC: -127,
    });
    assert.equal(deadRes.savedRecord.sensorOk, false);
    assert.match(deadRes.savedRecord.faultReason, /disconnected/);
  });

  test('15. savedRecord includes 90-day expiresAt Unix TTL for DynamoDB', () => {
    const res = evaluateReading(createInitialDeviceState('shop01'), {
      deviceId: 'shop01',
      time: atMin(baseMs, 0),
      tempC: 4.5,
    });
    const expected = Math.floor(baseMs / 1000) + 90 * 24 * 60 * 60;
    assert.equal(res.savedRecord.expiresAt, expected);
  });

  test('16. Out-of-order live reading saves to history without rewinding lastSeen/lastTempC', () => {
    const fresh = evaluateReading(createInitialDeviceState('shop01'), {
      deviceId: 'shop01',
      time: atMin(baseMs, 20),
      tempC: 4.8,
    });
    const stale = evaluateReading(fresh.nextState, {
      deviceId: 'shop01',
      time: atMin(baseMs, 5),
      tempC: 14.0,
    });
    assert.equal(stale.skippedLiveChecks, true);
    assert.equal(stale.savedRecord.outOfOrder, true);
    assert.equal(stale.alerts.length, 0);
    assert.equal(stale.nextState.lastSeen, atMin(baseMs, 20));
    assert.equal(stale.nextState.lastTempC, 4.8);
  });

  test('17. Door left open >= 2 min triggers 1 DOOR_OPEN alert and DOOR_CLOSED on close', () => {
    let state = createInitialDeviceState('shop01');
    const d0 = evaluateReading(state, { deviceId: 'shop01', time: atMin(baseMs, 0), tempC: 5.0, doorOpen: true });
    assert.equal(d0.alerts.length, 0);
    const d1 = evaluateReading(d0.nextState, { deviceId: 'shop01', time: atMin(baseMs, 1), tempC: 5.8, doorOpen: true });
    assert.equal(d1.alerts.length, 0);
    const d2 = evaluateReading(d1.nextState, { deviceId: 'shop01', time: atMin(baseMs, 2), tempC: 6.4, doorOpen: true });
    assert.deepEqual(d2.alerts.map((a) => a.type), ['DOOR_OPEN']);
    const d3 = evaluateReading(d2.nextState, { deviceId: 'shop01', time: atMin(baseMs, 3), tempC: 6.9, doorOpen: true });
    assert.equal(d3.alerts.length, 0); // deduplicated
    const d4 = evaluateReading(d3.nextState, { deviceId: 'shop01', time: atMin(baseMs, 4), tempC: 5.1, doorOpen: false });
    assert.deepEqual(d4.alerts.map((a) => a.type), ['DOOR_CLOSED']);
  });

  console.log(`\nAll ${results.length}/${results.length} CryoPulse scenarios passed.`);
}

run();
