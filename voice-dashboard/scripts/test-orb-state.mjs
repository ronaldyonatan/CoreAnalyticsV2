import test from 'node:test';
import assert from 'node:assert/strict';
import { orbState, coraOrbState, orbLoginPhase } from '../src/theme/orbState.ts';

test('login keeps microphone activation blue, then wake capture orange, then success green', () => {
  assert.equal(orbState('idle'), 'idle');
  assert.equal(orbState('listening', true), 'armed');
  assert.equal(orbState('authenticating'), 'listening');
  for (const phase of ['verified', 'charging', 'portal', 'flash']) assert.equal(orbState(phase), 'success');
});
test('CORA waits for a successful result before turning green', () => {
  assert.equal(coraOrbState('idle', false), 'idle');
  assert.equal(coraOrbState('idle', true), 'armed');
  for (const wake of ['preparing', 'listening', 'verifying']) assert.equal(coraOrbState(wake, true), 'listening');
  assert.equal(coraOrbState('success', true), 'success');
  for (const wake of ['denied', 'not-found', 'verification-error', 'backend-outdated']) assert.equal(coraOrbState(wake, true), 'idle');
});
test('native orb scenes receive the same phases as the Cosmic login scene', () => {
  for (const state of ['idle', 'armed', 'listening', 'success']) assert.equal(orbState(orbLoginPhase(state), state === 'armed'), state);
});
