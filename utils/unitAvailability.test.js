import test from 'node:test';
import assert from 'node:assert/strict';
import { rankUnitMatches } from './unitAvailability.js';

test('rankUnitMatches prefers uniqueCode over colliding serial', () => {
  const units = [
    { _id: '1', serialNumber: 'LENS-01', uniqueCode: 'X1', status: 'rented', branch: 'b1' },
    { _id: '2', serialNumber: 'OTHER', uniqueCode: 'LENS-01', status: 'available', branch: 'b1' },
  ];
  const ranked = rankUnitMatches(units, { value: 'LENS-01', preferredBranchId: 'b1' });
  assert.equal(String(ranked[0]._id), '2');
});

test('rankUnitMatches prefers available unit when serials collide', () => {
  const units = [
    { _id: '1', serialNumber: 'SN1', status: 'rented', branch: 'b2' },
    { _id: '2', serialNumber: 'SN1', status: 'available', branch: 'b1' },
  ];
  const ranked = rankUnitMatches(units, { value: 'SN1', preferredBranchId: 'b1' });
  assert.equal(String(ranked[0]._id), '2');
});
