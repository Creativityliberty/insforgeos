import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hasConfiguredAuthentication,
  isAuthorized,
  type ControlPlaneAuthConfig,
} from './security.js';

const config: ControlPlaneAuthConfig = {
  username: 'operator',
  password: 'a-long-browser-password',
  apiToken: 'a-separate-automation-token',
  publicUrl: 'https://control.example.com',
};

test('requires at least one configured control-plane credential', () => {
  assert.equal(hasConfiguredAuthentication(config), true);
  assert.equal(
    hasConfiguredAuthentication({ ...config, password: '', apiToken: '' }),
    false
  );
});

test('accepts valid Basic credentials and rejects invalid credentials', () => {
  const valid = Buffer.from('operator:a-long-browser-password').toString('base64');
  const invalid = Buffer.from('operator:wrong-password').toString('base64');

  assert.equal(isAuthorized(`Basic ${valid}`, config), true);
  assert.equal(isAuthorized(`Basic ${invalid}`, config), false);
});

test('accepts only the configured Bearer API token', () => {
  assert.equal(
    isAuthorized('Bearer a-separate-automation-token', config),
    true
  );
  assert.equal(isAuthorized('Bearer wrong-token', config), false);
  assert.equal(isAuthorized(undefined, config), false);
});
