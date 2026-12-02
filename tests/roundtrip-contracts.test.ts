import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RegionSource, type Region } from '../src/pack/catalog';
import { InstalledRegions, toNetwork, type DeviceStorage } from '../src/pack/installed';
import type { Observation } from '../src/field/observations';
import { profiles } from '../src/rules/passability';
import { preview, resume, planRoundTrip as planFromSession } from '../src/journey/session';
import {
  planRoundTrip,
  canStartRoundTrip,
  startRoundTrip,
  relocateRoundTrip,
  roundTripVerdict,
} from '../src/journey/roundtrip';
import * as hyphenShim from '../src/journey/round-trip';
import * as rootShim from '../src/roundtrip';
import type { RouteResult } from '../src/journey/route';
import type { Network } from '../src/graph/network';

class MemoryStorage implements DeviceStorage {
  private readonly data = new Map<string, string>();
  async getItem(key: string) { return this.data.get(key) ?? null; }
  async setItem(key: string, value: string) { this.data.set(key, value); }
  async removeItem(key: string) { this.data.delete(key); }
}

const at = Date.UTC(2025, 5, 16, 10);
const wheelchair = profiles[0]!;
const gentle = profiles[1]!;

async function setup(): Promise<{ region: Region; network: Network }> {
  const storage = new MemoryStorage();
  const store = new InstalledRegions(storage);
  const [region] = await store.download(new RegionSource(), 'riverside');
  assert.ok(region);
  return { region, network: toNetwork(region) };
}

function steps(result: RouteResult): string[] {
  assert.equal(result.kind, 'route');
  return result.legs.map(leg => leg.arc.edge.id + '/' + leg.arc.direction);
}

function closure(edgeId: string, note: string, durationMs = 3_600_000): Observation {
  return { id: 'test/' + edgeId + '/' + note, regionId: 'riverside', revision: 1,
    edgeId, note, startsAt: at, endsAt: at + durationMs };
}

test('round trip checks both legs and plans the return in the real reverse direction', async () => {
  const { region, network } = await setup();
  const trip = planRoundTrip(region, network, 'station', 'library', wheelchair, [], at);

  assert.equal(trip.status, 'complete');
  assert.equal(trip.possible, true);
  assert.equal(canStartRoundTrip(trip), true);
  assert.ok(trip.outboundRoute && trip.returnRoute);

  // Outbound: Tram stop -> Library via the forward-only East ramp (grade +6%
  // is exactly the Manual wheelchair uphill limit).
  assert.deepEqual(steps(trip.outbound.result),
    ['platform/forward', 'ramp/forward', 'library-walk/forward']);
  assert.equal(trip.outboundRoute!.metres, 109);

  // Return is a fresh swapped-endpoint plan: the ramp has no reverse arc, so
  // the true return direction uses the signal crossing / greenway / meadow.
  assert.deepEqual(steps(trip.returning.result),
    ['crossing/reverse', 'greenway/reverse', 'meadow-walk/reverse']);
  assert.equal(trip.returnRoute!.metres, 173);
  assert.ok(!trip.returnRoute!.legs.some(leg => leg.arc.edge.id === 'ramp'));

  // It must match an independent plan from Library back to Tram stop.
  const independent = preview(region, network, 'library', 'station', wheelchair, [], at);
  assert.deepEqual(steps(independent),
    ['crossing/reverse', 'greenway/reverse', 'meadow-walk/reverse']);

  // The session entry point and compatibility shims expose the same contract.
  const viaSession = planFromSession(region, network, 'station', 'library', wheelchair, [], at);
  assert.equal(viaSession.status, 'complete');
  assert.equal(typeof hyphenShim.planRoundTrip, 'function');
  assert.equal(typeof rootShim.planRoundTrip, 'function');
  assert.equal(roundTripVerdict(trip).headline, 'Both legs meet the selected passage conditions.');
});

test('gentler profile completes the round trip on the meadow corridor both ways', async () => {
  const { region, network } = await setup();
  const trip = planRoundTrip(region, network, 'station', 'library', gentle, [], at);
  assert.equal(trip.status, 'complete');
  assert.deepEqual(steps(trip.outbound.result),
    ['meadow-walk/forward', 'greenway/forward', 'crossing/forward']);
  assert.deepEqual(steps(trip.returning.result),
    ['crossing/reverse', 'greenway/reverse', 'meadow-walk/reverse']);
  assert.equal(trip.outboundRoute!.metres, 173);
  assert.equal(trip.returnRoute!.metres, 173);
});

test('when only the outbound is passable the outbound stays viewable and the round trip is declared impossible', async () => {
  const { region, network } = await setup();
  // Closing Greenway cuts the only legal return corridor for the wheelchair
  // profile (the East ramp is forward-only); the ramp outbound stays open.
  const records = [closure('greenway', 'Greenway resurfacing')];
  const trip = planRoundTrip(region, network, 'station', 'library', wheelchair, records, at);

  assert.equal(trip.status, 'outbound-only');
  assert.equal(trip.possible, false);
  assert.equal(canStartRoundTrip(trip), false);

  // The outbound result is still a full, viewable route.
  assert.ok(trip.outboundRoute);
  assert.deepEqual(steps(trip.outbound.result),
    ['platform/forward', 'ramp/forward', 'library-walk/forward']);

  // The return assessment carries the concrete blocking reasons.
  assert.equal(trip.returning.result.kind, 'unavailable');
  if (trip.returning.result.kind === 'unavailable') {
    assert.equal(trip.returning.result.cause, 'disconnected');
    assert.ok(trip.returning.result.blocked.some(row =>
      row.arc.edge.id === 'greenway' && row.reasons.some(reason => reason.code === 'observation')));
  }

  const verdict = roundTripVerdict(trip);
  assert.equal(verdict.status, 'outbound-only');
  assert.equal(verdict.outboundAvailable, true);
  assert.equal(verdict.returnAvailable, false);
  assert.match(verdict.headline, /round trip cannot be completed/);

  // Half-open closure window: at the exclusive end the return is legal again.
  const reopened = planRoundTrip(region, network, 'station', 'library', wheelchair, records,
    at + 3_600_000);
  assert.equal(reopened.status, 'complete');
});

test('when the outbound itself is blocked the plan is unavailable and start is rejected', async () => {
  const { region, network } = await setup();
  // Both legal first arcs out of the Tram stop are closed for the profile.
  const records = [closure('platform', 'Platform works'), closure('meadow-walk', 'Meadow works')];
  const trip = planRoundTrip(region, network, 'station', 'library', wheelchair, records, at);
  assert.equal(trip.status, 'unavailable');
  assert.equal(trip.outboundRoute, null);
  assert.equal(canStartRoundTrip(trip), false);
  assert.throws(() => startRoundTrip(trip), /outbound leg has no legal route/);
});

test('round-trip navigation switches to the return only after reaching the library', async () => {
  const { region, network } = await setup();
  const plan = planRoundTrip(region, network, 'station', 'library', wheelchair, [], at);
  let trip = startRoundTrip(plan);

  assert.equal(trip.phase, 'outbound');
  assert.equal(trip.active.destination, 'library');
  assert.deepEqual(trip.active.position, { kind: 'place', placeId: 'station' });

  // Mid-segment reposition on the East ramp: stay on the outbound.
  trip = relocateRoundTrip(network, trip, { x: 54, y: 75.5, accuracy: 3 });
  assert.equal(trip.phase, 'outbound');
  assert.equal(trip.active.destination, 'library');
  assert.deepEqual(trip.active.position, { kind: 'segment', edgeId: 'ramp', fraction: 0.5 });

  // A reposition all the way back to the Tram stop (the eventual return home)
  // while still outbound must NOT trigger the early switch.
  trip = relocateRoundTrip(network, trip, { x: 10, y: 88, accuracy: 3 });
  assert.equal(trip.phase, 'outbound', 'tram-stop reposition during outbound must not switch');
  assert.equal(trip.active.destination, 'library');
  assert.deepEqual(trip.active.position, { kind: 'place', placeId: 'station' });

  // Another junction that is not the turnaround: still outbound.
  trip = relocateRoundTrip(network, trip, { x: 70, y: 63, accuracy: 3 });
  assert.equal(trip.phase, 'outbound');
  assert.equal(trip.active.destination, 'library');

  // Arrival at the Library is the sole outbound -> return transition.
  trip = relocateRoundTrip(network, trip, { x: 110, y: 63, accuracy: 3 });
  assert.equal(trip.phase, 'return');
  assert.equal(trip.active.destination, 'station');
  assert.deepEqual(trip.active.position, { kind: 'place', placeId: 'library' });

  // Guidance resumed from the arrival point follows the genuine return route.
  const guidance = resume(region, network, trip.active, wheelchair, [], at);
  assert.deepEqual(steps(guidance),
    ['crossing/reverse', 'greenway/reverse', 'meadow-walk/reverse']);

  // Mid-return reposition on Greenway: remain on the return phase.
  trip = relocateRoundTrip(network, trip, { x: 47.5, y: 32.5, accuracy: 3 });
  assert.equal(trip.phase, 'return');
  assert.equal(trip.active.destination, 'station');
  assert.deepEqual(trip.active.position, { kind: 'segment', edgeId: 'greenway', fraction: 0.5 });

  // An unconfirmed fix suspends position but never changes the phase.
  trip = relocateRoundTrip(network, trip, { x: 0, y: 0, accuracy: 90 });
  assert.equal(trip.phase, 'return');
  assert.equal(trip.active.position.kind, 'lost');

  // Arrival back at the Tram stop completes the round trip.
  trip = relocateRoundTrip(network, trip, { x: 10, y: 88, accuracy: 3 });
  assert.equal(trip.phase, 'complete');
  assert.equal(trip.active.destination, 'station');
  const finished = resume(region, network, trip.active, wheelchair, [], at);
  assert.equal(finished.kind, 'route');
  if (finished.kind === 'route') assert.equal(finished.legs.length, 0);
});

test('return phase never switches back when the library fix is replayed', async () => {
  const { region, network } = await setup();
  const plan = planRoundTrip(region, network, 'station', 'library', wheelchair, [], at);
  let trip = relocateRoundTrip(network, startRoundTrip(plan), { x: 110, y: 63, accuracy: 3 });
  assert.equal(trip.phase, 'return');
  // Re-tapping the Library sample while returning is a reposition, not a reset.
  trip = relocateRoundTrip(network, trip, { x: 110, y: 63, accuracy: 3 });
  assert.equal(trip.phase, 'return');
  assert.equal(trip.active.destination, 'station');
});
