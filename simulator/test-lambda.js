import assert from 'node:assert/strict';
import { processReadingEvent } from '../lambda/ingest-reading.js';
import { runOfflineCheck } from '../lambda/check-offline.js';

class MockCmd {
  constructor(type, input) {
    this.type = type;
    this.input = input;
  }
}

function createMockClients({ failFirstConditionalPut = false } = {}) {
  const readings = [];
  const alertsHistory = [];
  const devices = new Map();
  const snsMessages = [];
  let conditionalFailedOnce = false;

  const ddb = {
    async send(cmd) {
      if (cmd.type === 'GetCommand') {
        return { Item: devices.get(cmd.input.Key.deviceId) };
      }
      if (cmd.type === 'ScanCommand') {
        return { Items: [...devices.values()] };
      }
      if (cmd.type === 'PutCommand') {
        if (cmd.input.TableName === 'CryoPulseReadings') {
          readings.push(cmd.input.Item);
          return {};
        }
        if (cmd.input.TableName === 'CryoPulseAlertsHistory') {
          alertsHistory.push(cmd.input.Item);
          return {};
        }
        if (cmd.input.TableName === 'CryoPulseDevices') {
          if (failFirstConditionalPut && !conditionalFailedOnce) {
            conditionalFailedOnce = true;
            const err = new Error('Conditional check failed');
            err.name = 'ConditionalCheckFailedException';
            throw err;
          }
          devices.set(cmd.input.Item.deviceId, cmd.input.Item);
          return {};
        }
      }
      throw new Error(`Unexpected command: ${cmd.type}`);
    },
  };

  const sns = {
    async send(cmd) {
      snsMessages.push(cmd.input);
      return { MessageId: `msg-${snsMessages.length}` };
    },
  };

  return {
    readings,
    alertsHistory,
    devices,
    snsMessages,
    clients: {
      ddb,
      sns,
      GetCommand: function (i) { return new MockCmd('GetCommand', i); },
      PutCommand: function (i) { return new MockCmd('PutCommand', i); },
      ScanCommand: function (i) { return new MockCmd('ScanCommand', i); },
      PublishCommand: function (i) { return new MockCmd('PublishCommand', i); },
    },
  };
}

async function main() {
  const env = {
    READINGS_TABLE: 'CryoPulseReadings',
    DEVICES_TABLE: 'CryoPulseDevices',
    SNS_TOPIC_ARN: 'arn:aws:sns:ap-south-1:000000000000:CryoPulseAlerts',
    NOW_OVERRIDE: '2027-01-10T02:00:00Z',
  };

  console.log('Running CryoPulse Lambda handler mock tests...\n');

  // 1. Reject cross-device spoofing
  {
    const mock = createMockClients();
    await assert.rejects(
      () =>
        processReadingEvent(
          { deviceId: 'shop02', topicDeviceId: 'shop01', time: '2027-01-10T02:00:00Z', tempC: 12.0 },
          mock.clients,
          env
        ),
      /Security mismatch/
    );
    assert.equal(mock.readings.length, 0);
    console.log('  PASS  1. Rejects spoofed deviceId !== topicDeviceId');
  }

  // 2. Retry once on ConditionalCheckFailedException and still publish SNS alert
  {
    const mock = createMockClients({ failFirstConditionalPut: true });
    const r1 = await processReadingEvent(
      { deviceId: 'shop01', topicDeviceId: 'shop01', time: '2027-01-10T02:00:00Z', tempC: 11.5 },
      mock.clients,
      env
    );
    assert.equal(r1.ok, true);
    assert.equal(mock.devices.get('shop01')?.version, 1);

    const r2 = await processReadingEvent(
      { deviceId: 'shop01', topicDeviceId: 'shop01', time: '2027-01-10T02:11:00Z', tempC: 12.0 },
      mock.clients,
      { ...env, NOW_OVERRIDE: '2027-01-10T02:11:00Z' }
    );
    assert.equal(r2.alertsSent, 1);
    assert.equal(mock.snsMessages.length, 1);
    assert.equal(mock.alertsHistory.length, 1);
    assert.match(mock.snsMessages[0].Subject, /HIGH/);
    console.log('  PASS  2. Retries ConditionalCheckFailedException, saves alert history, sends 1 SNS HIGH alert');
  }

  // 3. check-offline uses server clock (lastServerSeen) and skips concurrent collision gracefully
  {
    const mock = createMockClients({ failFirstConditionalPut: true });
    mock.devices.set('shop01', {
      deviceId: 'shop01',
      minTempC: 2,
      maxTempC: 8,
      offlineAfterMin: 5,
      alertState: 'NORMAL',
      lastSeen: '2027-01-10T03:00:00Z', // drifted ahead
      lastServerSeen: '2027-01-10T02:00:00Z', // real receipt time
      version: 2,
    });
    const skipped = await runOfflineCheck('2027-01-10T02:06:00Z', mock.clients, env);
    assert.equal(skipped.alertsSent, 0); // skipped cleanly due to concurrent write
    assert.equal(mock.snsMessages.length, 0);

    const fired = await runOfflineCheck('2027-01-10T02:06:00Z', mock.clients, env);
    assert.equal(fired.alertsSent, 1);
    assert.equal(mock.snsMessages.length, 1);
    assert.match(mock.snsMessages[0].Subject, /OFFLINE/);
    console.log('  PASS  3. check-offline uses lastServerSeen and handles concurrent write conflict');
  }

  console.log('\nAll 3/3 Lambda handler mock tests passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
