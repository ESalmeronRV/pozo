import test from 'node:test';
import assert from 'node:assert/strict';
import { campaignStartPolicy, campaignRunUsed, utcDayKey } from '../src/save.js';

test('el intento de campaña usa el día UTC del servidor y no el día local', () => {
  const beforeUtcMidnight = new Date('2026-12-24T00:30:00+02:00');
  assert.equal(utcDayKey(beforeUtcMidnight), '2026-12-23');
  assert.equal(campaignRunUsed({
    mode: 'campaign', day: '2026-12-23', used: true,
  }, utcDayKey(beforeUtcMidnight)), true);
  assert.equal(campaignRunUsed({
    mode: 'campaign', day: '2026-12-22', used: true,
  }, utcDayKey(beforeUtcMidnight)), false, 'un intento de ayer no bloquea el nuevo día');
  assert.equal(campaignRunUsed({
    mode: 'daily', day: '2026-12-23', used: true,
  }, utcDayKey(beforeUtcMidnight)), false, 'el estado de campaña no altera el reto diario');
});

test('la campaña local solo sustituye al online sin URL o sin respuesta de red', () => {
  assert.equal(campaignStartPolicy({ apiConfigured: false, linkedAccount: false }), 'local');
  assert.equal(campaignStartPolicy({
    apiConfigured: true, linkedAccount: true, error: { code: 'network_error' },
  }), 'local');
  assert.equal(campaignStartPolicy({
    apiConfigured: true, linkedAccount: false, error: { code: 'network_error', status: 0 },
  }), 'local');
});

test('API accesible requiere cuenta o conserva el error de clasificación sin descender localmente', () => {
  assert.equal(campaignStartPolicy({ apiConfigured: true, linkedAccount: false }), 'require_account');
  assert.equal(campaignStartPolicy({
    apiConfigured: true, linkedAccount: false, error: { code: 'ranked_disabled', status: 503 },
  }), 'require_account');
  assert.equal(campaignStartPolicy({ apiConfigured: true, linkedAccount: true }), 'ranked');
  assert.equal(campaignStartPolicy({
    apiConfigured: true, linkedAccount: true, error: { code: 'ranked_disabled', status: 503 },
  }), 'blocked');
  assert.equal(campaignStartPolicy({
    apiConfigured: true, linkedAccount: true, error: { code: 'invalid_response', status: 200 },
  }), 'blocked');
});
