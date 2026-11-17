export type OrbState = 'idle' | 'armed' | 'listening' | 'success';
export type CoraVoiceState = 'idle' | 'preparing' | 'listening' | 'verifying' | 'success' | 'denied' | 'not-found' | 'verification-error' | 'backend-outdated';

export function orbState(phase: string, listening = false): OrbState {
  if (['verified', 'charging', 'portal', 'flash'].includes(phase)) return 'success';
  if (phase === 'authenticating') return 'listening';
  return listening || phase === 'listening' ? 'armed' : 'idle';
}

export function coraOrbState(wake: CoraVoiceState, microphoneActive = false): OrbState {
  if (wake === 'success') return 'success';
  if (['preparing', 'listening', 'verifying'].includes(wake)) return 'listening';
  return wake === 'idle' && microphoneActive ? 'armed' : 'idle';
}

export function orbLoginPhase(state: OrbState): 'idle' | 'listening' | 'authenticating' | 'verified' {
  return state === 'armed' ? 'listening' : state === 'listening' ? 'authenticating' : state === 'success' ? 'verified' : 'idle';
}
