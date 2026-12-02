import type { Network } from '../graph/network';
import { forRegion, type Observation } from '../field/observations';
import type { Profile } from '../rules/passability';
import { plan, type Route, type RouteResult } from './route';
import { begin, relocate, type Guidance } from './session';
import type { Fix } from '../locate/project';
import type { Region } from '../pack/catalog';

/**
 * A round trip pairs two place endpoints:
 * - `originId` is where the walk starts and where the return ends (e.g. Tram stop);
 * - `destinationId` is the turnaround place (e.g. Library).
 *
 * The return leg is always planned independently with the endpoints swapped on
 * the same directed network. Grades are signed per arc and one-way segments only
 * emit their permitted arc, so reversing the outbound legs would not be a valid
 * implementation of the real return direction.
 */
export type RoundTripLegKey = 'outbound' | 'return';

export type RoundTripLeg = {
  key: RoundTripLegKey;
  /** Place the leg starts from. */
  originId: string;
  /** Place the leg is heading to. */
  destinationId: string;
  /** Full routing result for this leg, evaluated at the shared clock reading. */
  result: RouteResult;
};

/**
 * - `complete`: both legs satisfy the selected profile at the evaluation time.
 * - `outbound-only`: the outbound route exists but the return does not; the
 *   outbound stays viewable while the round trip itself cannot be completed.
 * - `unavailable`: the outbound has no legal route.
 */
export type RoundTripStatus = 'complete' | 'outbound-only' | 'unavailable';

export type RoundTripPlan = {
  kind: 'round-trip';
  regionId: string;
  revision: number;
  originId: string;
  destinationId: string;
  profileId: string;
  evaluatedAt: number;
  outbound: RoundTripLeg;
  returning: RoundTripLeg;
  status: RoundTripStatus;
  /** True exactly when both legs have a legal route. */
  possible: boolean;
  /** Outbound route when available (it remains viewable in every non-empty case). */
  outboundRoute: Route | null;
  /** Return route when available, planned in the true return direction. */
  returnRoute: Route | null;
};

/** Navigation phase of an active round trip. */
export type RoundTripPhase = 'outbound' | 'return' | 'complete';

/**
 * Mutable navigation state for a round trip. `active` is the single-leg
 * guidance for the phase currently being walked; its `destination` changes only
 * when the outbound destination is actually reached.
 */
export type RoundTripGuidance = {
  kind: 'round-trip-guidance';
  regionId: string;
  revision: number;
  originId: string;
  destinationId: string;
  phase: RoundTripPhase;
  /** Guidance for the active leg. */
  active: Guidance;
  /** Whether the pre-departure return assessment found a legal route. */
  returnPlanned: boolean;
};

/** Alias for callers that prefer the "session" vocabulary. */
export type RoundTripSession = RoundTripGuidance;

function buildLeg(
  network: Network,
  region: Region,
  profile: Profile,
  observations: readonly Observation[],
  at: number,
  key: RoundTripLegKey,
  originId: string,
  destinationId: string,
): RoundTripLeg {
  const result = plan(network, {
    regionId: region.id,
    revision: region.revision,
    origin: { kind: 'place', placeId: originId },
    destination: destinationId,
    profile,
    observations,
    at,
  });
  return { key, originId, destinationId, result };
}

/**
 * Evaluate both legs of a round trip against the same profile, field records
 * and clock reading. The return request swaps the endpoints, so the router
 * evaluates the genuine return-direction arcs (direction restrictions, signed
 * grades and hard restrictions all apply as on every other plan).
 */
export function planRoundTrip(
  region: Region,
  network: Network,
  originId: string,
  destinationId: string,
  profile: Profile,
  records: readonly Observation[],
  at: number,
): RoundTripPlan {
  const observations = forRegion(records, region);
  const outbound = buildLeg(network, region, profile, observations, at,
    'outbound', originId, destinationId);
  const returning = buildLeg(network, region, profile, observations, at,
    'return', destinationId, originId);

  const outboundRoute = outbound.result.kind === 'route' ? outbound.result : null;
  const returnRoute = returning.result.kind === 'route' ? returning.result : null;
  const status: RoundTripStatus = outboundRoute && returnRoute ? 'complete'
    : outboundRoute ? 'outbound-only' : 'unavailable';

  return {
    kind: 'round-trip',
    regionId: region.id,
    revision: region.revision,
    originId,
    destinationId,
    profileId: profile.id,
    evaluatedAt: at,
    outbound,
    returning,
    status,
    possible: status === 'complete',
    outboundRoute,
    returnRoute,
  };
}

/** Whether the planned round trip can be started as full round-trip navigation. */
export function canStartRoundTrip(plan: RoundTripPlan): boolean {
  return plan.status === 'complete' &&
    plan.outboundRoute !== null && plan.outboundRoute.legs.length > 0;
}

/** True when the guidance position is a confirmed fix at the given place. */
export function isAtPlace(guidance: Guidance, placeId: string): boolean {
  return guidance.position.kind === 'place' && guidance.position.placeId === placeId;
}

/**
 * Begin round-trip navigation on the outbound leg. Throws when the outbound
 * has no route; the UI gates the primary action on {@link canStartRoundTrip}.
 */
export function startRoundTrip(plan: RoundTripPlan): RoundTripGuidance {
  if (plan.kind !== 'round-trip' || !plan.outboundRoute) {
    throw new Error('The outbound leg has no legal route, so round-trip navigation cannot start.');
  }
  return {
    kind: 'round-trip-guidance',
    regionId: plan.regionId,
    revision: plan.revision,
    originId: plan.originId,
    destinationId: plan.destinationId,
    phase: 'outbound',
    active: begin(plan.outboundRoute),
    returnPlanned: plan.returnRoute !== null,
  };
}

/** Alias matching the `begin(route)` vocabulary of single-leg sessions. */
export const beginRoundTrip = startRoundTrip;

/**
 * Transition the session from the outbound phase to the return phase. The
 * active guidance is re-aimed at the trip origin while keeping the current
 * measured position/fix, so the next `resume` plans the real return from the
 * arrival point. This is the ONLY outbound -> return transition.
 */
export function switchToReturn(
  trip: RoundTripGuidance,
  current?: Guidance,
): RoundTripGuidance {
  const active = current ?? trip.active;
  const returnGuidance: Guidance = {
    regionId: trip.regionId,
    revision: trip.revision,
    destination: trip.originId,
    position: active.position,
    fix: active.fix,
  };
  return { ...trip, phase: 'return', active: returnGuidance };
}

/**
 * Apply a location fix to a round-trip session.
 *
 * Phase changes are gated strictly on arrival at the place the current phase
 * is heading to:
 * - outbound: a fix at `destinationId` (the library) switches to the return leg;
 *   any repositioning elsewhere — including a fix at the tram stop / return
 *   home while still outbound — only updates the outbound position and never
 *   switches early;
 * - return: a fix at `originId` (the tram stop) marks the trip complete;
 * - other fixes (mid-segment points, other junctions, lost fixes) leave the
 *   phase untouched.
 */
export function relocateRoundTrip(
  network: Network,
  trip: RoundTripGuidance,
  fix: Fix,
): RoundTripGuidance {
  const relocated = relocate(network, trip.active, fix);

  if (trip.phase === 'outbound' && isAtPlace(relocated, trip.destinationId)) {
    return switchToReturn(trip, relocated);
  }
  if (trip.phase === 'return' && isAtPlace(relocated, trip.originId)) {
    return { ...trip, phase: 'complete', active: relocated };
  }
  return { ...trip, active: relocated };
}

/** Alias for callers using the "relocate the round trip" word order. */
export const roundTripRelocate = relocateRoundTrip;

/** Human-readable verdict for the pre-departure check (used by the UI/tests). */
export function roundTripVerdict(plan: RoundTripPlan): {
  status: RoundTripStatus;
  complete: boolean;
  outboundAvailable: boolean;
  returnAvailable: boolean;
  headline: string;
} {
  const outboundAvailable = plan.outboundRoute !== null;
  const returnAvailable = plan.returnRoute !== null;
  const headline = plan.status === 'complete'
    ? 'Both legs meet the selected passage conditions.'
    : plan.status === 'outbound-only'
      ? 'The return leg does not meet the selected passage conditions; the round trip cannot be completed.'
      : 'The outbound leg does not meet the selected passage conditions.';
  return {
    status: plan.status,
    complete: plan.possible,
    outboundAvailable,
    returnAvailable,
    headline,
  };
}
