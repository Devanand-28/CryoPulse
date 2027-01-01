/**
 * CryoPulse Alert Engine (self-contained copy for AWS Lambda zip bundle).
 * Matches simulator/alert-engine.js rules exactly.
 */
export {
  DEFAULT_DEVICE_CONFIG,
  createInitialDeviceState,
  evaluateOffline,
  evaluateReading,
  isValidReading,
} from './alert-engine-core.js';
