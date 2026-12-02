import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { RegionSource, type Region } from '../pack/catalog';
import { InstalledRegions, toNetwork } from '../pack/installed';
import { FieldLog, forRegion, type Observation } from '../field/observations';
import { active, profiles } from '../rules/passability';
import { begin, preview, relocate, resume, type Guidance } from '../journey/session';
import {
  planRoundTrip, canStartRoundTrip, startRoundTrip, relocateRoundTrip,
  type RoundTripGuidance, type RoundTripLeg, type RoundTripPlan,
} from '../journey/roundtrip';
import type { RouteResult } from '../journey/route';
import { RegionMap, type MapRouteOverlay } from './RegionMap';

const source = new RegionSource();
const installed = new InstalledRegions(AsyncStorage);
const field = new FieldLog(AsyncStorage);
const minute = 60_000;
const demoStart = Date.UTC(2025, 5, 16, 10);

function Action({ label, onPress, selected, disabled, primary }: {
  label: string;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
  primary?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected, disabled }}
      onPress={onPress} disabled={disabled}
      style={({ pressed }) => [styles.action, (selected || primary) && styles.chosen,
        disabled && styles.disabled, pressed && styles.pressed]}>
      <Text style={[styles.actionText, (selected || primary) && styles.chosenText]}>{label}</Text>
    </Pressable>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return <View style={styles.card}><Text accessibilityRole="header" style={styles.heading}>{title}</Text>{children}</View>;
}

function RouteDetails({ result, region, planned = false }: {
  result: RouteResult; region: Region; planned?: boolean;
}) {
  if (result.kind === 'unavailable') {
    const message = {
      location: 'Position unavailable. Use a usable location sample to resume.',
      'blocked-position': 'Stopped at the current segment. No allowed way off this segment is confirmed.',
      disconnected: 'No route meets the selected conditions.',
    }[result.cause];
    return <View style={styles.stack}>
      <Text accessibilityLiveRegion="polite" style={styles.warning}>{message}</Text>
      {result.blocked.map(({ arc, reasons }) => (
        <Text key={arc.edge.id + '/' + arc.direction} style={styles.body}>
          {arc.edge.name} toward {region.places.find(place => place.id === arc.to)?.name ?? arc.to}
          {' · '}{reasons.map(reason => reason.message).join(' ')}
        </Text>
      ))}
    </View>;
  }
  return <View style={styles.stack}>
    <Text accessibilityLiveRegion="polite" style={styles.summary}>
      {result.legs.length ? Math.round(result.metres) + (planned ? ' m' : ' m remaining') : 'At the destination'}
    </Text>
    {result.legs.map(({ arc, metres, fromFraction }, i) => (
      <View key={arc.edge.id + '/' + i} style={styles.leg}>
        <Text style={styles.label}>{arc.edge.name} · {Math.round(metres)} m</Text>
        <Text style={styles.body}>
          {fromFraction > 0 && fromFraction < 1 ? 'From current position toward ' : 'Toward '}
          {region.places.find(place => place.id === arc.to)?.name ?? arc.to}
          {' · grade '}{arc.slope}% · {arc.edge.surface}
        </Text>
        <Text style={styles.muted}>
          {arc.edge.crossing === 'none' ? 'Path' : arc.edge.crossing === 'signal' ? 'Signal crossing' : 'Marked crossing'}
          {' · survey '}{arc.edge.surveyedOn}
        </Text>
      </View>
    ))}
  </View>;
}

function RoundTripLegCard({ title, leg, region }: {
  title: string; leg: RoundTripLeg; region: Region;
}) {
  const passable = leg.result.kind === 'route';
  return (
    <View style={styles.tripLegCard}>
      <View style={styles.tripLegHeader}>
        <Text style={styles.label}>{title}</Text>
        <Text accessibilityRole="text" style={[styles.tripChip,
          passable ? styles.tripChipOk : styles.tripChipBad]}>
          {passable ? 'Conditions met' : 'Not passable'}
        </Text>
      </View>
      <RouteDetails result={leg.result} region={region} planned />
    </View>
  );
}

function RoundTripPanel({ plan, region, busy, onStart }: {
  plan: RoundTripPlan; region: Region; busy: boolean; onStart: () => void;
}) {
  const name = (id: string) => region.places.find(place => place.id === id)?.name ?? id;
  const complete = plan.status === 'complete';
  return (
    <View style={styles.tripPanel}>
      <Text accessibilityRole="header" style={styles.tripTitle}>Round-trip check</Text>
      <Text style={styles.muted}>
        {`Outbound ${name(plan.originId)} → ${name(plan.destinationId)} and return ` +
        `${name(plan.destinationId)} → ${name(plan.originId)} are planned separately on the ` +
        'directed map, so one-way segments and signed grades apply in the real return direction.'}
      </Text>
      <RoundTripLegCard
        title={`Outbound · ${name(plan.originId)} → ${name(plan.destinationId)}`}
        leg={plan.outbound} region={region} />
      <RoundTripLegCard
        title={`Return · ${name(plan.destinationId)} → ${name(plan.originId)}`}
        leg={plan.returning} region={region} />
      {complete ? (
        <View style={[styles.tripBanner, styles.tripBannerOk]}>
          <Text accessibilityLiveRegion="polite" style={styles.tripBannerOkText}>
            {`Both legs meet the selected profile — round trip feasible: ` +
            `${Math.round(plan.outboundRoute?.metres ?? 0)} m out + ` +
            `${Math.round(plan.returnRoute?.metres ?? 0)} m back.`}
          </Text>
        </View>
      ) : plan.status === 'outbound-only' ? (
        <View style={[styles.tripBanner, styles.tripBannerWarn]}>
          <Text accessibilityLiveRegion="assertive" style={styles.tripBannerWarnText}>
            Only the outbound leg meets the passage conditions. You can still review the
            outbound route above, but this round trip cannot be completed.
          </Text>
        </View>
      ) : (
        <View style={[styles.tripBanner, styles.tripBannerWarn]}>
          <Text accessibilityLiveRegion="assertive" style={styles.tripBannerWarnText}>
            The outbound leg has no route under the selected conditions, so this round trip cannot start.
          </Text>
        </View>
      )}
      <Action label="Start round trip" primary disabled={busy || !canStartRoundTrip(plan)}
        onPress={onStart} />
      {!complete && <Text style={styles.muted}>
        The “Start walk” action below still opens the available outbound route as a one-way walk.
      </Text>}
    </View>
  );
}

function PhaseTrack({ phase }: { phase: RoundTripGuidance['phase'] }) {
  const phases = [
    { id: 'outbound', label: 'Outbound' },
    { id: 'return', label: 'Return' },
    { id: 'complete', label: 'Complete' },
  ] as const;
  const currentIndex = phase === 'outbound' ? 0 : phase === 'return' ? 1 : 2;
  return (
    <View style={styles.phaseRow}>
      {phases.map((item, index) => {
        const state = index < currentIndex ? 'done' : index === currentIndex ? 'active' : 'todo';
        return (
          <View key={item.id} style={[styles.phaseChip,
            state === 'done' && styles.phaseChipDone,
            state === 'active' && styles.phaseChipActive]}>
            <Text style={[styles.phaseChipText,
              state === 'done' && styles.phaseChipTextDone,
              state === 'active' && styles.phaseChipTextOn]}>
              {item.label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

export default function App() {
  const [regions, setRegions] = useState<Region[]>([]);
  const [records, setRecords] = useState<Observation[]>([]);
  const [regionId, setRegionId] = useState('');
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(true);
  const [storageReady, setStorageReady] = useState(false);
  const [notice, setNotice] = useState('');
  const [origin, setOrigin] = useState('');
  const [destination, setDestination] = useState('');
  const [profileId, setProfileId] = useState(profiles[0]!.id);
  const [guidance, setGuidance] = useState<Guidance | null>(null);
  const [trip, setTrip] = useState<RoundTripGuidance | null>(null);
  const [at, setAt] = useState(demoStart);
  const [edgeId, setEdgeId] = useState('');
  const [note, setNote] = useState('');
  const [windowMinutes, setWindowMinutes] = useState(30);
  const writeInProgress = useRef(false);

  const region = regions.find(item => item.id === regionId);
  const network = region && toNetwork(region);
  const profile = profiles.find(item => item.id === profileId) ?? profiles[0]!;
  const destinations = region?.places.filter(place => place.destination) ?? [];
  const observations = region ? forRegion(records, region) : [];
  const activeIds = new Set(observations.filter(row => active(row, at)).map(row => row.edgeId));
  const roundTrip = region && network && origin && destination ?
    planRoundTrip(region, network, origin, destination, profile, records, at) : undefined;
  const result = region && network ? (
    trip ? resume(region, network, trip.active, profile, records, at) :
      guidance ? resume(region, network, guidance, profile, records, at) :
        origin && destination ? preview(region, network, origin, destination, profile, records, at) : undefined
  ) : undefined;

  function selectRegion(next?: Region) {
    const places = next?.places.filter(place => place.destination) ?? [];
    setRegionId(next?.id ?? '');
    setOrigin(places[0]?.id ?? '');
    setDestination(places[1]?.id ?? '');
    setEdgeId(next?.segments[0]?.id ?? '');
    setNote('');
    setGuidance(null);
    setTrip(null);
  }

  function applySampleFix(fix: { x: number; y: number; accuracy: number }) {
    if (!network) return;
    if (trip) setTrip(relocateRoundTrip(network, trip, fix));
    else if (guidance) setGuidance(relocate(network, guidance, fix));
  }

  useEffect(() => {
    let live = true;
    Promise.all([installed.read(), field.read()]).then(([storedRegions, storedRecords]) => {
      if (!live) return;
      setRegions(storedRegions);
      setRecords(storedRecords);
      selectRegion(storedRegions[0]);
      setStorageReady(true);
    }).catch(error => {
      if (live) setNotice(String(error.message ?? error));
    }).finally(() => {
      if (live) setBusy(false);
    });
    return () => { live = false; };
  }, []);

  async function write(operation: () => Promise<void>) {
    if (writeInProgress.current || !storageReady) return;
    writeInProgress.current = true;
    setBusy(true);
    setNotice('');
    try {
      await operation();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Device storage is unavailable.');
    } finally {
      setBusy(false);
      writeInProgress.current = false;
    }
  }

  function download(id: string) {
    if (offline) return;
    void write(async () => {
      const next = await installed.download(source, id);
      setRegions(next);
      if (!regionId) selectRegion(next.find(item => item.id === id));
      setNotice('Region saved to this device.');
    });
  }

  function remove(id: string) {
    if (guidance?.regionId === id || trip?.regionId === id) return;
    void write(async () => {
      const next = await installed.remove(id);
      setRegions(next);
      if (id === regionId) selectRegion(next[0]);
      setNotice('Region removed from this device.');
    });
  }

  function addObservation() {
    if (!region) return;
    void write(async () => {
      const next = await field.add(region, { edgeId, note, startsAt: at, endsAt: at + windowMinutes * minute });
      setRecords(next);
      setNote('');
      setNotice('Closure saved on this device.');
    });
  }

  function withdraw(id: string) {
    void write(async () => {
      setRecords(await field.withdraw(id));
      setNotice('Closure withdrawn.');
    });
  }

  const position = trip?.active.position ?? guidance?.position;
  const positionName = position?.kind === 'place' ? network?.places.get(position.placeId)?.name :
    position?.kind === 'segment' ? network?.segments.get(position.edgeId)?.name +
      ' · ' + Math.round(position.fraction * 100) + '% from mapped start' : 'Unconfirmed location';

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.brand}>TrailKind</Text>
          <Text style={styles.subtitle}>Offline accessible walks</Text>
          <Text style={styles.headerStatus}>{offline ? 'Offline mode' : 'Sample catalogue available'}</Text>
        </View>
        <View style={styles.content}>
          <Card title="Offline areas">
            <Text style={styles.body}>The sample catalogue uses synthetic maps. Saved areas and closures stay on this device.</Text>
            <Action label={offline ? 'Reconnect catalogue' : 'Work offline'} selected={offline} onPress={() => setOffline(!offline)} />
            {source.list().map(entry => {
              const local = regions.find(item => item.id === entry.id);
              return <View style={styles.region} key={entry.id}>
                <View style={styles.stack}>
                  <Text style={styles.label}>{entry.name}</Text>
                  <Text style={styles.muted}>{local ? 'Saved · revision ' + local.revision : 'Not downloaded'}</Text>
                </View>
                <View style={styles.row}>
                  {local ? <>
                    <Action label={regionId === local.id ? 'Area selected' : 'Open area'}
                      selected={regionId === local.id} disabled={busy || guidance !== null || trip !== null}
                      onPress={() => selectRegion(local)} />
                    <Action label="Remove area"
                      disabled={busy || guidance?.regionId === local.id || trip?.regionId === local.id}
                      onPress={() => remove(local.id)} />
                    {entry.revision > local.revision && <Action label="Update area"
                      disabled={offline || busy || guidance !== null || trip !== null}
                      onPress={() => download(entry.id)} />}
                  </> : <Action label="Download area" primary disabled={offline || busy || !storageReady}
                    onPress={() => download(entry.id)} />}
                </View>
              </View>;
            })}
          </Card>
          {(busy || notice) && <Text accessibilityLiveRegion="polite" style={styles.body}>
            {busy ? 'Reading or saving device data…' : notice}
          </Text>}
          {region && network && <>
            <Card title={region.name + ' map'}>
              <RegionMap network={network} route={result?.kind === 'route' ? result : undefined}
                extraRoutes={!guidance && !trip && roundTrip?.returnRoute ?
                  [{ route: roundTrip.returnRoute, color: '#b45309', width: 2.6 }] as readonly MapRouteOverlay[] :
                  undefined}
                position={position} blocked={activeIds} />
              <View style={styles.row}>
                <Text style={styles.muted}>Green route · amber return · blue location · dashed closure</Text>
                <Text style={styles.muted}>{new Date(at).toISOString().slice(11, 16)} UTC sample time</Text>
              </View>
              <Action label="Advance sample clock by 15 minutes" disabled={busy} onPress={() => setAt(at + 15 * minute)} />
            </Card>
            <Card title={guidance || trip ? 'Active walk' : 'Plan a walk'}>
              {trip ? <View style={styles.stack}>
                <Text style={styles.label}>
                  {trip.phase === 'outbound'
                    ? 'Round trip · Outbound to ' + (network.places.get(trip.destinationId)?.name ?? trip.destinationId)
                    : trip.phase === 'return'
                      ? 'Round trip · Return to ' + (network.places.get(trip.originId)?.name ?? trip.originId)
                      : 'Round trip complete at ' + (network.places.get(trip.originId)?.name ?? trip.originId)}
                </Text>
                <PhaseTrack phase={trip.phase} />
                <Text accessibilityLiveRegion="polite" style={styles.body}>{positionName}</Text>
              </View> : guidance ? <View style={styles.stack}>
                <Text style={styles.label}>{'To ' + (network.places.get(guidance.destination)?.name ?? guidance.destination)}</Text>
                <Text accessibilityLiveRegion="polite" style={styles.body}>{positionName}</Text>
              </View> : <>
                <Text style={styles.label}>From</Text>
                <View style={styles.row}>{destinations.map(place =>
                  <Action key={place.id} label={place.name} selected={origin === place.id} disabled={busy}
                    onPress={() => setOrigin(place.id)} />)}</View>
                <Text style={styles.label}>To</Text>
                <View style={styles.row}>{destinations.map(place =>
                  <Action key={place.id} label={place.name} selected={destination === place.id} disabled={busy}
                    onPress={() => setDestination(place.id)} />)}</View>
              </>}
              <Text style={styles.label}>Access profile</Text>
              <View style={styles.row}>{profiles.map(item =>
                <Action key={item.id} label={item.label} selected={item.id === profileId} disabled={busy}
                  onPress={() => setProfileId(item.id)} />)}</View>
              {(guidance || trip) && result && <RouteDetails result={result} region={region} />}
              {trip ? <Action label="End round trip" disabled={busy} onPress={() => setTrip(null)} />
                : guidance ? <Action label="End walk" disabled={busy} onPress={() => setGuidance(null)} />
                : <>
                  {roundTrip && <RoundTripPanel plan={roundTrip} region={region} busy={busy}
                    onStart={() => {
                      if (roundTrip && canStartRoundTrip(roundTrip)) setTrip(startRoundTrip(roundTrip));
                    }} />}
                  {result?.kind === 'route' && result.legs.length > 0 &&
                    <Action label="Start walk" primary disabled={busy}
                      onPress={() => setGuidance(begin(result))} />}
                </>}
            </Card>
            {(guidance || trip) && <Card title="Location samples">
              <Text style={styles.body}>Select a junction or a measured point on a segment. Routing starts from the projected position.</Text>
              <View style={styles.row}>{region.places.map(place =>
                <Action key={place.id} label={place.name} disabled={busy}
                  onPress={() => applySampleFix({ x: place.x, y: place.y, accuracy: 3 })} />)}</View>
              <View style={styles.row}>
                {region.segments.map(edge => {
                  const a = network.places.get(edge.from);
                  const b = network.places.get(edge.to);
                  if (!a || !b) return null;
                  return <Action key={edge.id} label={'Midpoint · ' + edge.name} disabled={busy}
                    onPress={() => applySampleFix(
                      { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, accuracy: 3 })} />;
                })}
                <Action label="Location unavailable" disabled={busy}
                  onPress={() => applySampleFix({ x: 0, y: 0, accuracy: 90 })} />
              </View>
            </Card>}
            <Card title="Field closures">
              <Text style={styles.body}>Choose a local segment and record when it becomes impassable.</Text>
              <View style={styles.row}>{region.segments.map(edge =>
                <Action key={edge.id} label={edge.name} selected={edgeId === edge.id} disabled={busy}
                  onPress={() => setEdgeId(edge.id)} />)}</View>
              <TextInput accessibilityLabel="Closure reason" placeholder="Closure reason" placeholderTextColor="#596b62"
                style={styles.input} value={note} onChangeText={setNote} editable={!busy} maxLength={160} />
              <View style={styles.row}>{[15, 30, 60].map(duration =>
                <Action key={duration} label={duration + ' min'} selected={windowMinutes === duration} disabled={busy}
                  onPress={() => setWindowMinutes(duration)} />)}</View>
              <Action label="Record closure" primary disabled={busy || !note.trim() || !edgeId} onPress={addObservation} />
              {observations.map(row => (
                <View key={row.id} style={styles.leg}>
                  <Text style={styles.label}>{network.segments.get(row.edgeId)?.name ?? row.edgeId} · {row.note}</Text>
                  <Text style={styles.muted}>
                    {active(row, at) ? 'Active' : at < row.startsAt ? 'Scheduled' : 'Expired'} · through{' '}
                    {new Date(row.endsAt).toISOString().slice(11, 16)} UTC
                  </Text>
                  <Action label="Withdraw closure" disabled={busy} onPress={() => withdraw(row.id)} />
                </View>
              ))}
            </Card>
          </>}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f4f6ef' },
  page: { width: '100%', maxWidth: 660, alignSelf: 'center', paddingBottom: 36 },
  header: { backgroundColor: '#154838', padding: 24, paddingTop: 34, gap: 5 },
  brand: { fontSize: 34, fontWeight: '800', letterSpacing: -1, color: '#f5f9ea' },
  subtitle: { color: '#e2edde', fontSize: 16 },
  headerStatus: { marginTop: 10, fontSize: 14, fontWeight: '700', color: '#e0f2ae' },
  content: { padding: 14, gap: 12 },
  card: { backgroundColor: '#fff', borderColor: '#dbe4d9', borderWidth: 1,
    borderRadius: 16, padding: 15, gap: 10 },
  heading: { color: '#163b2e', fontWeight: '800', fontSize: 20 },
  body: { fontSize: 15, lineHeight: 21, color: '#253c32' },
  label: { fontSize: 15, fontWeight: '700', color: '#172e25' },
  muted: { color: '#456054', fontSize: 13, lineHeight: 18 },
  region: { borderTopWidth: 1, borderColor: '#dbe4d9', paddingTop: 10, gap: 7 },
  stack: { gap: 5 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  action: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start',
    borderRadius: 10, backgroundColor: '#eaf0e5', borderColor: '#d7e3d4',
    borderWidth: 1, paddingHorizontal: 12, paddingVertical: 7 },
  chosen: { borderColor: '#1b5d47', backgroundColor: '#1b5d47' },
  actionText: { fontSize: 14, fontWeight: '600', color: '#193d30' },
  chosenText: { color: '#fff' },
  disabled: { opacity: 0.48 },
  pressed: { opacity: 0.75 },
  summary: { fontSize: 17, fontWeight: '800', color: '#165440' },
  warning: { fontSize: 15, lineHeight: 21, fontWeight: '700', color: '#863a29' },
  leg: { borderTopWidth: 1, borderColor: '#dbe4d9', paddingVertical: 8, gap: 3 },
  input: { padding: 10, borderColor: '#aebfb3', borderWidth: 1, borderRadius: 10,
    color: '#253c32', minHeight: 44, fontSize: 15 },
  tripPanel: { gap: 8, borderTopWidth: 1, borderColor: '#dbe4d9', paddingTop: 10 },
  tripTitle: { fontSize: 16, fontWeight: '800', color: '#163b2e' },
  tripLegCard: { borderWidth: 1, borderColor: '#d7e3d4', borderRadius: 12,
    padding: 10, gap: 6, backgroundColor: '#fbfcf8' },
  tripLegHeader: { flexDirection: 'row', justifyContent: 'space-between',
    alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  tripChip: { fontSize: 12, fontWeight: '800', paddingHorizontal: 8, paddingVertical: 3,
    borderRadius: 999, overflow: 'hidden' },
  tripChipOk: { backgroundColor: '#dcefe4', color: '#155c43' },
  tripChipBad: { backgroundColor: '#f6ded6', color: '#863a29' },
  tripBanner: { borderRadius: 12, padding: 11 },
  tripBannerOk: { backgroundColor: '#e2f0e6', borderColor: '#b9dcc6', borderWidth: 1 },
  tripBannerWarn: { backgroundColor: '#f8e7e0', borderColor: '#e3b8a8', borderWidth: 1 },
  tripBannerOkText: { fontSize: 14, lineHeight: 20, fontWeight: '700', color: '#155c43' },
  tripBannerWarnText: { fontSize: 14, lineHeight: 20, fontWeight: '800', color: '#863a29' },
  phaseRow: { flexDirection: 'row', gap: 7, flexWrap: 'wrap' },
  phaseChip: { borderRadius: 999, borderWidth: 1, borderColor: '#d7e3d4',
    backgroundColor: '#eef2ea', paddingHorizontal: 12, paddingVertical: 6 },
  phaseChipDone: { backgroundColor: '#dcefe4', borderColor: '#9ccfb2' },
  phaseChipActive: { backgroundColor: '#1b5d47', borderColor: '#1b5d47' },
  phaseChipText: { fontSize: 13, fontWeight: '700', color: '#5a6f64' },
  phaseChipTextDone: { color: '#155c43' },
  phaseChipTextOn: { color: '#fff' },
});
